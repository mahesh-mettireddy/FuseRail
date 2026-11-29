---
name: flagsmith-agent-canary
description: End-to-end Flagsmith CLI v2 workflow for AI agent canary rollouts - fail-closed CI gating, token-minimal Bayesian experiment audits (--json --jq), kill-switch incident response, human-gated production promotion, and stale-flag cleanup PRs with git and gh.
---

# Flagsmith Agent Canary

Use this skill to inspect and safety-check a Flagsmith canary from a local agent or CI runner. The skill is offline-safe: missing credentials or the Flagsmith CLI must stop an operation rather than imply success.

## Safety rules

- Never print, store, or commit API keys. Use the Flagsmith CLI's existing local authentication or environment configuration.
- Use Flagsmith CLI v2; do not use an MCP server for experiment operations.
- Prefer projected JSON with `--json --jq` to minimize returned data.
- Treat the `ser.*` key as a server-side secret. Do not send it to a browser.
- Do not promote an experiment based on a point estimate alone. Require a 95% posterior interval and a clear policy-violation guardrail.
- Human approval is required before any production rollout or cleanup action.

## Query a narrow API projection

The helper takes an API path and an optional jq projection:

```sh
skills/flagsmith-agent-canary/scripts/fs_query.sh api/v1/projects/ '.[].name'
```

The helper invokes `flagsmith api <path> --json --jq <filter> --no-input` (add `--sdk` for SDK routes such as `api/v1/flags/`). Check `flagsmith api --help` when the installed CLI differs. It exits nonzero when the binary is unavailable or CLI authentication fails.

## CI safety gate

Provide a feature name that must already be enabled:

```sh
skills/flagsmith-agent-canary/scripts/ci_gate.sh canary-deploys
```

The gate uses `flagsmith eval <feature> --test --json --no-input`. A missing CLI, missing environment, or disabled feature fails the gate. Do not add a success fallback.

## Experiment setup guidance

Use the Flagsmith CLI v2 help output for the installed version before creating resources. For a multivariate flag, create the feature with control first, then add each variation with an explicit key and weight:

```text
flagsmith feature create <feature-name> --value control --enabled
flagsmith feature variant add <feature-name> --value <value> --key <stable-variant-key> --weight <weight>
```

Every variation needs its own explicit `--key`; an omitted key can result in zero recorded exposures. After a flag mutation, request an immediate environment refresh in the serving application. The local Flagsmith SDK should use a server-side Environment Key, a two-second refresh interval, events enabled, and a `DefaultFlag(False, None)` failure handler.

## Bayesian release review

Track `ticket_resolved` as the primary conversion and `policy_violation` as a guardrail. Keep identity assignment stable across repeat sessions. Estimate the posterior probability that treatment beats control and report the 95% credible interval. Continue or reject when the guardrail regresses or the evidence is uncertain. Only a separate, explicit human decision can authorize production rollout.

Report the result in one line the human can check, for example: `P(win)=99.9% · 95% CI +25.9% to +188.7% · guardrail clear → promote`. If the interval crosses zero, say so and recommend collecting more sessions instead of promoting.

## Put out a fire

When a tool misbehaves in production, trip its flag first and investigate second:

```sh
flagsmith flag disable tool_issue_refund --no-input --yes
flagsmith evaluate tool_issue_refund --test --json --no-input
```

The `--test` evaluation must now exit nonzero, because the flag is disabled. Only then report the fire as contained. Record what was disabled, when, and why in the incident note or PR description so the follow-up has a trail.

## Promote the winner (after human approval)

Stop and ask the human for an explicit yes before this step. Show the one-line review summary above. Only after approval, shift all traffic to the winning variant and verify it:

```sh
flagsmith flag update prompt_variant --weight <candidate-variant-key>=100 -p <project-id> -e <client-environment-key> --json --no-input --yes
flagsmith flag get prompt_variant --json --no-input
```

Weight variants by their key, as Flagsmith stores it (for example `Variant_1`); read the keys with `flagsmith feature variant list prompt_variant --json`. `control` is reserved for the share no variant claims, so it cannot be weighted directly: giving the candidate 100% leaves control 0%. Admin commands need an Organisation API key in `FLAGSMITH_API_KEY` (`prefix.secret`); legacy user tokens are rejected. Admin commands need `FLAGSMITH_API_KEY` plus a project and the client-side environment key; read both from `flagsmith api --sdk api/v1/environment-document/ --jq '{api_key, project: .project.id}'` so the server-side key never appears on a command line.

If the human declines or does not answer, leave the weights unchanged.

## Clean up flag debt

Once the winner is fully rolled out, remove the losing branch and the flag check in a reviewed pull request. The CLI chains with `git`, `grep` and `gh`:

```sh
git switch -c cleanup/prompt-variant
grep -rn "prompt_variant" --include='*.py' --include='*.ts' --include='*.tsx' .
# Edit each call site: keep the winning path, delete the control branch.
git commit -am "Remove prompt_variant flag after canary promotion"
gh pr create --title "Promote candidate prompt after canary review" \
  --body "Canary promoted after human approval. Removes the control variant and the flag check."
```

Archive the feature only after the PR is merged and deployed, so no running code still reads it:

```sh
flagsmith feature update prompt_variant --archive --no-input --yes
```

Inspect a command's JSON shape once, then project later reads with `--jq` so the agent only receives the fields it needs. Record the token count of each call in the run log.
