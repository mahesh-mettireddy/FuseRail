# FuseRail

**Live demo:** https://fuserail.onrender.com (free tier; the first request may take up to a minute while the service wakes).

FuseRail is an open-source runtime safety switchboard for AI agents. It combines fail-closed feature flags, PII redaction, policy-aware tool access, offline canary replays, Bayesian promotion checks, and one explicit human release gate.

## What it does

- **Runtime protection:** server-side Flagsmith evaluation with false defaults, prompt-injection blocking, local emergency kill switch, stable prompt-variant exposure events, and `API_KEY` (`sk-*`, `ser.*`, `ghp_*`, `gsk_*`, `AIza*`), `US_SSN`, email, phone, and Luhn-validated credit-card redaction in chat (with candidate card masking in chaos comparison). Microsoft Presidio is optional and lazy-loaded; deterministic redaction remains available without it or an NLP model.
- **Offline replay:** boots without credentials, Flagsmith CLI, Pi, or provider keys. Missing flags produce `DefaultFlag(False)` semantics, tool permissions remain disabled, and chat uses a deterministic responder.
- **Canary experiments:** simulates persistent session assignments with `ticket_resolved` as the primary conversion and `policy_violation` as a guardrail. Bayesian comparison reports the probability of treatment beating control and a 95% credible interval. Simulation output is not production telemetry.
- **Release control:** a LangGraph checkpointed interrupt pauses rollout requests for one explicit human decision. After a human approves, a LangGraph `promote` node sets the candidate variant to 100% in Flagsmith (when `FLAGSMITH_API_KEY` is configured). FuseRail previews the cleanup PR but never opens it.
- **Portable skill:** `skills/flagsmith-agent-canary/SKILL.md` and its scripts use the Flagsmith CLI v2 and fail closed when required tools or configuration are missing.

No paid service is required for local development. Live Flagsmith and model integrations are optional and depend on the provider's available free tier and limits.

## Requirements

- Python 3.11+
- Node.js 18+ and npm
- Optional: Flagsmith Python SDK/CLI, a server-side Environment Key (`ser.*`), Google/Groq provider keys, and the Pi CLI

## Quick start

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
npm --prefix frontend install
Copy-Item .env.example .env
.\scripts\dev.ps1
```

The API is at `http://localhost:8000`; the Vite UI is at `http://localhost:5173`. On systems with a POSIX shell, `sh scripts/dev.sh` starts both processes.

For an offline startup, leave all optional `.env` values blank. The API reports `fail_closed_offline`; the UI shows that state and disables unsafe actions. To enable Flagsmith, set `FLAGSMITH_ENVIRONMENT_KEY` to a server-side key. Never put this value in frontend configuration. Optional configuration: `CORS_ORIGINS` (backend allowed browser origins), `VITE_API_URL` (frontend API base URL, default `http://localhost:8000`), `FLAGSMITH_ENVIRONMENT` (used by `ci_gate.sh`). Optional LLM order is Gemini 2.5 Flash, Groq Llama 3.3 70B, then deterministic response.

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Runtime mode and effective flags |
| `POST` | `/api/chat` | Inspect, redact, and safely respond to a sandbox request |
| `POST` | `/api/kill-switch` | Set the local emergency switch; with an Admin API key, also disable or re-enable `tool_issue_refund` in Flagsmith |
| `POST` | `/api/chaos/compare` | Compare simulated unprotected and guarded paths; no refund is executed |
| `POST` | `/api/experiments/run` | Run an offline experiment replay |
| `GET` | `/api/experiments/stream?scenario=clear_winner&sessions=300` | Stream synthetic persistent-ID canary batches as SSE |
| `GET` | `/api/skill/xray` | Compare raw/projected Flagsmith JSON and return the canary skill text |
| `POST` | `/api/release/request` | Pause at the human release boundary |
| `GET` | `/api/release/{thread_id}` | Read release decision state |
| `POST` | `/api/release/approve` | Resume the paused graph with the human decision; when approved, promote the candidate in Flagsmith (if configured) and return a cleanup diff/PR command preview |
| `POST` | `/api/release/reset` | Restore the `prompt_variant` canary split after a promotion |

Requests and responses are strict Pydantic contracts in `backend/schemas.py`. All routes are under `/api`.

The control API is intended for local use and has no authentication middleware. Keep it bound to loopback; add identity and access controls before exposing it beyond a trusted workstation.

The chaos comparison is a demonstration: its unprotected refund is simulated, while the protected path applies the local fuse and attempts a Flagsmith environment refresh and `policy_violation` event when the SDK is configured. The streaming arena generates simulated sessions. In live mode each persistent identity (`user_0001`…) is bucketed by Flagsmith through `get_experiment_flag("prompt_variant")`, which records the exposure, and its simulated `ticket_resolved` / `policy_violation` outcomes are sent with `track_event`, so the traffic is synthetic but the experiment data in Flagsmith is real. With `FLAGSMITH_API_KEY` set, the kill switch and an approved release change flags in Flagsmith through the Flagsmith CLI. The cleanup diff and `gh pr create` command are previews; FuseRail never runs `gh`.

## Flagsmith notes

- The backend only accepts a `ser.*` server-side Environment Key and never sends it to the browser.
- Enable `prompt_variants_enabled` and an experiment-backed `prompt_variant` feature to record identity exposures. Without them, the control prompt remains in use.
- Feature defaults fail closed. Local evaluation requests a two-second refresh interval and enables SDK events where supported; `update_environment()` is called after local kill-switch changes.
- Keep kill-switch containment local and immediate. A remote environment refresh is attempted after the local state change; network propagation time cannot be guaranteed by this application.
- Use explicit variation keys and weights when creating multivariate features. Approval sets the flag's single non-control variant to 100%, reading its key from the environment document (pin one with `FLAGSMITH_CANDIDATE_VARIANT` if there are several). `control` is the remainder and cannot be weighted directly.
- Remote writes are opt-in: set `FLAGSMITH_API_KEY` to an Organisation API key (Organisation settings → API Keys; format `prefix.secret`; the CLI rejects legacy 40-character user tokens) alongside the `ser.*` key and install the Flagsmith CLI v2. FuseRail discovers the project and client-side environment key from the environment document, then runs `flagsmith flag update … --no-input --yes`. Keys are passed through environment variables only. Without them, every write is skipped and the local fail-closed state still applies.
- Remote writes change a shared environment. Anyone who can reach the API can trip the kill switch or approve a promotion, so keep a public deployment on a demo environment.
- CLI query and CI helpers are in `skills/flagsmith-agent-canary/scripts/`. They require existing CLI authentication and do not prompt.

## Development and verification

```powershell
python scripts/preflight.py
pytest -q
python -m ruff check .
npm --prefix frontend run build
```

Benchmark a captured Flagsmith response and its jq projection using the same sample:

```sh
python skills/flagsmith-agent-canary/scripts/token_benchmark.py \
  --raw-json raw.json --projection projected.json
```

The benchmark reports measured token counts only; it does not claim an unmeasured savings percentage.

The checked-in example payload is explicitly synthetic and offline-safe. Reproducing its measured `cl100k_base` counts:

```powershell
python skills/flagsmith-agent-canary/scripts/token_benchmark.py --raw-json skills/flagsmith-agent-canary/examples/flagsmith-xray-raw.json --projection skills/flagsmith-agent-canary/examples/flagsmith-xray-projected.json
```

| Representation | `cl100k_base` tokens | Difference |
| --- | ---: | ---: |
| Raw Flagsmith-style JSON sample | 345 | Baseline |
| `--json --jq` projection | 98 | 247 fewer |
| Measured reduction | — | **71.59% saved** |
