# FuseRail

**Feature flags as circuit breakers for AI agents.**

FuseRail sits between an AI agent and the tools it can call. Flagsmith decides what the agent is allowed to do, live, without a redeploy. A human decides what ships.

**Live demo:** https://fuserail.onrender.com
<sub>Free hosting tier: the first request can take up to a minute while the server wakes.</sub>

---

## The problem

AI agents now call real tools: they issue refunds, change data and ship code. One bad prompt can make an agent do something expensive, and most agents have no off switch you can flip in production.

## What FuseRail does

| | Feature | What you see |
|---|---|---|
| 🛡️ | **Fail-closed runtime** | Every tool sits behind a Flagsmith flag. If Flagsmith is unreachable, every flag reads off. The agent fails closed, never open. |
| ⚡ | **Kill switch** | A prompt injection trips the fuse locally in milliseconds, then FuseRail turns the refund tool off **in Flagsmith itself**. |
| 🔒 | **PII redaction** | Card numbers, emails, phone numbers, SSNs and API keys are masked before the model sees them (Microsoft Presidio, with a built-in fallback). |
| 🧪 | **Real A/B experiment** | A prompt canary runs on Flagsmith Experimentation: Flagsmith buckets each user and receives real exposure and conversion events. |
| 📊 | **Honest statistics** | Bayesian win probability and a 95% credible interval, with `policy_violation` as a safety guardrail. If the interval crosses 0%, FuseRail says *inconclusive* and blocks the rollout. |
| 🙋 | **Human approval** | A LangGraph `interrupt()` pauses the agent before any rollout. Only after a human clicks Approve does it promote the winner in Flagsmith. |
| 🧾 | **Agent Skill** | A spec-compliant Agent Skill that takes a coding agent through the whole Flagsmith job with the Flagsmith CLI v2, using token-minimal `--json --jq` reads. |

## See it in 60 seconds

Open the [live demo](https://fuserail.onrender.com) and follow the three tabs:

1. **Sandbox → Run Attack Comparison.** One prompt-injection attack goes through two agents. The unprotected agent loses $999 and leaks the card (simulated). FuseRail loses $0, redacts the card, and switches off `tool_issue_refund` in Flagsmith. Click **Reset Fuse** to turn it back on.
2. **Canary → Clear Winner → Launch Red-Team Arena.** 300 persistent users stream through a real Flagsmith experiment. Watch the credible interval move and the event count reach Flagsmith.
3. **Release Gate → Request Human Approval → Approve.** The agent waits for you. Approval promotes the candidate to 100% in Flagsmith and shows a cleanup PR diff. **Reset gate** restores the 50/50 split.

## How it works

```mermaid
flowchart LR
    U[User request] --> G[FuseRail guardrails<br/>injection scan · PII redaction]
    G --> F{Flagsmith flags<br/>local evaluation, 2s refresh}
    F -- tool allowed --> T[Agent tool<br/>e.g. issue_refund]
    F -- off or unreachable --> B[Blocked, fails closed]
    G -- attack detected --> K[Kill switch<br/>local trip + CLI write to Flagsmith]
    E[Canary arena] -- exposures + events --> X[Flagsmith Experimentation]
    X --> S[Bayesian review<br/>95% interval + guardrail]
    S --> H[LangGraph interrupt<br/>human approves]
    H --> P[Promote in Flagsmith<br/>+ cleanup PR preview]
```

**Where Flagsmith does the work**

| Action | Flagsmith call |
|---|---|
| Read flags | Python SDK, local evaluation, `DefaultFlag(False, None)` fallback, 2-second refresh, events on |
| Trip / reset the fuse | `flagsmith flag update tool_issue_refund --disable / --enable`, then `update_environment()` |
| Bucket a user | `get_experiment_flag("prompt_variant", identifier="user_0001")` (records the exposure) |
| Report results | `track_event("ticket_resolved")` and `track_event("policy_violation")` for the same identifier |
| Promote the winner | `flagsmith flag update prompt_variant --weight <candidate>=100`, only after human approval |
| Token-minimal reads | `flagsmith api api/v1/flags/ --sdk --json --jq '…'` |

## Measured results

From the live demo:

| Measurement | Result |
|---|---|
| Attack containment (local fuse) | **50–140 ms** across live runs |
| Flagsmith write after a trip (CLI round trip) | about 2 s |
| Events sent to Flagsmith per arena run (300 users) | about 500 |
| Live CLI token X-Ray (`cl100k_base`) | **291 → 98 tokens, 66.3% saved** |

Reproducible offline with the checked-in sample:

```sh
python skills/flagsmith-agent-canary/scripts/token_benchmark.py \
  --raw-json skills/flagsmith-agent-canary/examples/flagsmith-xray-raw.json \
  --projection skills/flagsmith-agent-canary/examples/flagsmith-xray-projected.json
```

| Representation | `cl100k_base` tokens |
|---|---:|
| Raw Flagsmith-style JSON sample | 345 |
| `--json --jq` projection | 98 |
| **Reduction** | **71.59%** |

---

## Quick start

**You need:** Python 3.11+, Node.js 18+ and npm. No keys and no paid services. FuseRail boots fully offline and fails closed.

```sh
git clone https://github.com/mahesh-mettireddy/FuseRail.git
cd FuseRail
python -m venv .venv
```

Activate the virtual environment (`source .venv/bin/activate` on macOS/Linux, `.\.venv\Scripts\Activate.ps1` on Windows), then:

```sh
python -m pip install -r requirements.txt
npm --prefix frontend install
cp .env.example .env            # Windows: Copy-Item .env.example .env
```

Start the API and the UI together:

```sh
sh scripts/dev.sh               # Windows: .\scripts\dev.ps1
```

| Service | URL |
|---|---|
| UI | http://localhost:5173 |
| API | http://localhost:8000 |

**What should happen:** with an empty `.env`, the header shows **Fail-Closed**, every flag reads off, and tools stay blocked. That is the safe default working.

### Run as one container

```sh
docker build -t fuserail .
docker run --env-file .env -p 7860:7860 fuserail
```

The image builds the UI, serves it from the API, and installs the Flagsmith CLI v2 (checksum-verified). Open http://localhost:7860.

## Connect Flagsmith

### 1. Create these in your Flagsmith environment

| Name | Type | Purpose |
|---|---|---|
| `support_agent_enabled` | Flag | Turns on LLM replies (off means a deterministic fallback reply) |
| `tool_issue_refund` | Flag | Allows the refund tool. The kill switch turns this off. |
| `pii_strict` | Flag | Adds Presidio NLP redaction in chat (built-in patterns always run) |
| `prompt_variants_enabled` | Flag | Lets chat use the experiment's prompt variant |
| `prompt_variant` | Multivariate flag | `control` value plus one candidate variant, 50/50 |
| `ticket_resolved` | Metric (higher is better) | Primary experiment metric |
| `policy_violation` | Metric (lower is better) | Safety guardrail |
| Experiment on `prompt_variant` | Experiment | Primary metric `ticket_resolved` |

### 2. Set environment variables

| Variable | Required | What it does |
|---|---|---|
| `FLAGSMITH_ENVIRONMENT_KEY` | For live flags | Server-side key (`ser.…`). Never sent to the browser. |
| `FLAGSMITH_API_KEY` | For remote writes | **Organisation API key** (`prefix.secret`, from Organisation settings → API Keys). Lets the kill switch and approvals change flags. The CLI rejects legacy 40-character user tokens. |
| `FLAGSMITH_CANDIDATE_VARIANT` | Optional | Pins the variant key to promote. Leave blank to read it from Flagsmith. |
| `GOOGLE_API_KEY` / `GROQ_API_KEY` | Optional | LLM replies: Gemini 2.5 Flash, then Groq Llama 3.3 70B, then a deterministic fallback |
| `CORS_ORIGINS` | Optional | Allowed browser origins for local development |

Remote writes also need the Flagsmith CLI v2 on the server (the Docker image includes it). FuseRail finds the project and client-side environment key from the environment document, so you don't need `flagsmith login` or a `flagsmith.json` file. Keys travel only through environment variables, never on a command line.

## The Agent Skill

[`skills/flagsmith-agent-canary/SKILL.md`](skills/flagsmith-agent-canary/SKILL.md) takes a coding agent through a full Flagsmith job with the CLI:

1. **Safety rules:** no keys in output, human approval before production changes
2. **Query a narrow projection:** `--json --jq` so the agent reads only what it needs
3. **CI safety gate:** `flagsmith eval <flag> --test` fails the build when a flag is off
4. **Experiment setup:** multivariate flags with explicit variant keys
5. **Bayesian release review:** a one-line summary the human can check
6. **Put out a fire:** disable a broken tool's flag and confirm it is off
7. **Promote the winner:** only after an explicit human yes
8. **Clean up flag debt:** `git`, `grep` and `gh pr create`, then archive the flag

Helper scripts in `skills/flagsmith-agent-canary/scripts/` stop with an error when the CLI or credentials are missing. They never fake success.

## API

All routes are under `/api` and use strict Pydantic contracts (`backend/schemas.py`).

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/health` | Mode, live flags, CLI and remote-write availability |
| `POST` | `/api/chat` | Inspect, redact and answer a request safely |
| `POST` | `/api/chaos/compare` | Run one attack through unprotected and protected paths |
| `POST` | `/api/kill-switch` | Trip or reset the fuse (and the Flagsmith flag, if configured) |
| `GET` | `/api/experiments/stream` | Stream the canary arena as server-sent events |
| `POST` | `/api/experiments/run` | Instant offline replay |
| `GET` | `/api/skill/xray` | Live CLI raw vs `--jq` token comparison, plus the skill text |
| `POST` | `/api/release/request` | Pause the release graph for a human decision |
| `GET` | `/api/release/{thread_id}` | Read a release decision |
| `POST` | `/api/release/approve` | Resume with the human decision; promote in Flagsmith when approved |
| `POST` | `/api/release/reset` | Restore the 50/50 canary split |

## Honest scope

- **Simulated:** the unprotected agent's $999 refund, and the arena's user traffic. The arena's **Flagsmith exposures and events are real**.
- **Preview only:** the cleanup PR diff and `gh pr create` command. FuseRail never runs `gh`.
- **No authentication:** the API has no login. With remote writes on, anyone who can reach it can trip your flags or promote a variant. Point a public deployment at a demo environment only.
- **Propagation:** the local fuse is instant. How fast a Flagsmith change reaches other services depends on the network and their refresh interval.

## Develop and test

```sh
python scripts/preflight.py       # shows which optional tools and keys are present
pytest -q                         # 80 tests, no network or keys needed
python -m ruff check .
npm --prefix frontend run build   # type-checks and builds the UI
```

## Project layout

```text
backend/            FastAPI app, guardrails, Flagsmith client and CLI writes, LangGraph release graph
frontend/           React + Vite + Tailwind UI (Sandbox, Canary, Release Gate)
skills/             flagsmith-agent-canary Agent Skill, helper scripts, token benchmark
tests/              pytest suite (Flagsmith, CLI and LangGraph paths all mocked)
scripts/            dev launchers and preflight check
Dockerfile          single-container build with the Flagsmith CLI v2
```

## Tech stack

Flagsmith (Python SDK and CLI v2) · FastAPI · LangGraph · Microsoft Presidio · tiktoken · React · Vite · Tailwind CSS

## License

[MIT](LICENSE). Free to use, change and share.
