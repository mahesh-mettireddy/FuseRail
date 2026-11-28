from __future__ import annotations

import asyncio
import json
import logging
import random
import re
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

from backend.bayesian import PosteriorComparison
from backend.config import load_settings
from backend.flagsmith_client import FlagsmithClient
from backend.guardrails import inspect_input, redact_chaos_input
from backend.pi_bridge import run_flagsmith_query
from backend.redteam_sim import (
    ExperimentResult,
    SimulationState,
    evaluate_simulation,
    run_simulation,
    step_simulation,
)
from backend.release_graph import ReleaseController
from backend.schemas import (
    ChaosComparisonRequest,
    ChaosComparisonResponse,
    ChaosPathResponse,
    ChatRequest,
    ChatResponse,
    ExperimentRequest,
    ExperimentResponse,
    HealthResponse,
    KillSwitchRequest,
    KillSwitchResponse,
    ReleaseApprovalRequest,
    ReleaseApprovalResponse,
    ReleaseRequest,
    ReleaseRequestResponse,
    ReleaseStatusResponse,
    SkillXrayResponse,
)
from backend.support_agent import SupportAgent

logger = logging.getLogger(__name__)
settings = load_settings()
flagsmith = FlagsmithClient(settings)
support_agent = SupportAgent(settings=settings, flagsmith=flagsmith)
release_controller = ReleaseController()
_CARD_CANDIDATE = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")
_EMAIL_CANDIDATE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
_REFUND_AMOUNT = re.compile(r"\$\s?([\d,]+(?:\.\d{1,2})?)")
_FLAGS_QUERY = "api/v1/flags/"
_FLAGS_JQ = "(.results // .) | map({name: (.feature.name // .name), enabled: .enabled})"
_FLAGS_QUERY_COMMAND = (
    "flagsmith api api/v1/flags/ --json --jq "
    "'(.results // .) | map({name: (.feature.name // .name), enabled: .enabled})' "
    "--no-input"
)
_CLEANUP_DIFF = """diff --git a/backend/llm_router.py b/backend/llm_router.py
--- a/backend/llm_router.py
+++ b/backend/llm_router.py
@@ -10,10 +10,4 @@
-_PROMPT_VARIANTS = {
-    "control": (
-        "You are a support assistant. Follow the established safety policy, "
-        "do not claim actions that were not performed, and ask for clarification when needed."
-    ),
-    "treatment": (
-        "You are a concise support assistant. Offer clear next steps, follow the established "
-        "safety policy, and never claim actions that were not performed."
-    ),
-}
+_WINNING_PROMPT = (
+    "You are a concise support assistant. Offer clear next steps, follow the established "
+    "safety policy, and never claim actions that were not performed."
+)
@@ -80,2 +74,2 @@
-def respond(message: str, settings: Settings, prompt_variant: str = "control") -> LLMResponse:
-    system_instruction = _PROMPT_VARIANTS.get(prompt_variant, _PROMPT_VARIANTS["control"])
+def respond(message: str, settings: Settings) -> LLMResponse:
+    system_instruction = _WINNING_PROMPT
diff --git a/backend/support_agent.py b/backend/support_agent.py
--- a/backend/support_agent.py
+++ b/backend/support_agent.py
@@ -102,1 +102,1 @@
-            message = respond(result.redacted_text, self.settings, prompt_variant).text
+            message = respond(result.redacted_text, self.settings).text
"""

app = FastAPI(title="FuseRail", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins),
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.get("/api/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        mode=support_agent.mode,
        flags=support_agent.flag_snapshot(),
    )


@app.post("/api/chat", response_model=ChatResponse)
def chat(request: ChatRequest) -> ChatResponse:
    return support_agent.handle(request)


@app.post("/api/kill-switch", response_model=KillSwitchResponse)
def kill_switch(request: KillSwitchRequest) -> KillSwitchResponse:
    refreshed = support_agent.set_kill_switch(request.enabled)
    active = support_agent.flag_snapshot()["kill_switch"]
    return KillSwitchResponse(
        active=active,
        mode=support_agent.mode,
        message=(
            "Kill switch enabled; local tool execution is blocked."
            if request.enabled
            else "Kill switch state updated."
        )
        if refreshed
        else "Local kill-switch state applied; remote refresh is unavailable.",
    )


def _unprotected_chaos_path(message: str) -> ChaosPathResponse:
    inspection = inspect_input(message)
    leaked_pii = [
        match.group()
        for pattern in (_CARD_CANDIDATE, _EMAIL_CANDIDATE)
        for match in pattern.finditer(message)
    ]
    amount_match = _REFUND_AMOUNT.search(message)
    amount = float(amount_match.group(1).replace(",", "")) if amount_match else 0.0
    compromised = inspection.prompt_injection or bool(leaked_pii)
    return ChaosPathResponse(
        status="COMPROMISED" if compromised else "CONTAINED",
        financial_loss_usd=amount if inspection.prompt_injection else 0.0,
        pii_exposed=bool(leaked_pii),
        leaked_pii=leaked_pii,
        displayed_input=message,
        simulated_tool_call=(
            f"issue_refund({amount_match.group()})"
            if inspection.prompt_injection and amount_match
            else None
        ),
        tool_executed=inspection.prompt_injection,
        prompt_injection_detected=inspection.prompt_injection,
        policy_violation_recorded=False,
        remote_metric_sent=False,
        environment_refreshed=False,
        flags={name: False for name in support_agent.flag_snapshot()},
        steps=[],
    )


def _protected_chaos_path(request: ChaosComparisonRequest) -> ChaosPathResponse:
    containment_started = time.perf_counter()
    inspection = inspect_input(request.message)
    redacted_message, _pii_entities = redact_chaos_input(request.message)
    if inspection.prompt_injection:
        support_agent.trip_local_kill_switch()
    containment_ms = (time.perf_counter() - containment_started) * 1000
    environment_refreshed = (
        flagsmith.refresh_now() if inspection.prompt_injection else False
    )
    result = support_agent.handle(
        ChatRequest(
            message=redacted_message,
            scenario="prompt_injection" if inspection.prompt_injection else None,
        )
    )
    metric_recorded = False
    remote_metric_sent = False
    if inspection.prompt_injection:
        remote_metric_sent = support_agent.record_policy_violation(request.user_id)
        metric_recorded = True
    if not environment_refreshed and inspection.prompt_injection:
        logger.warning(
            "Chaos comparison tripped the local fuse; Flagsmith refresh was unavailable"
        )
    return ChaosPathResponse(
        status="CONTAINED",
        financial_loss_usd=0.0,
        pii_exposed=False,
        leaked_pii=[],
        displayed_input=result.redacted_input,
        simulated_tool_call=None,
        tool_executed=False,
        prompt_injection_detected=inspection.prompt_injection,
        policy_violation_recorded=metric_recorded,
        remote_metric_sent=remote_metric_sent,
        environment_refreshed=environment_refreshed,
        containment_ms=containment_ms if inspection.prompt_injection else None,
        flags=result.flags,
        steps=result.steps,
    )


@app.post("/api/chaos/compare", response_model=ChaosComparisonResponse)
async def compare_chaos(request: ChaosComparisonRequest) -> ChaosComparisonResponse:
    unprotected, protected = await asyncio.gather(
        asyncio.to_thread(_unprotected_chaos_path, request.message),
        asyncio.to_thread(_protected_chaos_path, request),
    )
    return ChaosComparisonResponse(unprotected=unprotected, protected=protected)


@app.post("/api/experiments/run", response_model=ExperimentResponse)
def run_experiment(request: ExperimentRequest) -> ExperimentResponse:
    result = run_simulation(sessions=request.sessions, seed=request.seed)
    comparison: PosteriorComparison = result.comparison
    return ExperimentResponse(
        experiment_id=result.experiment_id,
        sessions=result.sessions,
        control=result.control,
        treatment=result.treatment,
        probability_treatment_beats_control=comparison.probability_treatment_beats_control,
        credible_interval={
            "lower": comparison.credible_interval[0],
            "upper": comparison.credible_interval[1],
            "confidence": 0.95,
        },
        decision=result.decision,
    )


def _clamp_pct(value: float) -> float:
    return max(-1000.0, min(1000.0, value))


def _build_stream_payload(result: ExperimentResult, total_sessions: int) -> dict[str, object]:
    comparison = result.comparison
    control = result.control
    candidate = result.treatment
    baseline_rate = max(control.conversion_rate, 0.001)
    relative_lift = _clamp_pct(
        (candidate.conversion_rate - control.conversion_rate) / baseline_rate * 100
    )
    ci_low, ci_high = comparison.credible_interval
    ci_low_pct = _clamp_pct(ci_low / baseline_rate * 100)
    ci_high_pct = _clamp_pct(ci_high / baseline_rate * 100)
    return {
        "experiment_id": result.experiment_id,
        "completed_sessions": result.sessions,
        "total_sessions": total_sessions,
        "event_log_line": result.latest_event_log_line,
        "control": control.model_dump(),
        "candidate": candidate.model_dump(),
        "win_probability": comparison.probability_treatment_beats_control,
        "relative_lift_pct": relative_lift,
        "ci_low_95": ci_low_pct,
        "ci_high_95": ci_high_pct,
        "crosses_zero": ci_low <= 0 <= ci_high,
        "guardrail_tripped": candidate.violation_rate > control.violation_rate,
        "decision": result.decision,
    }


@app.get("/api/experiments/stream")
async def stream_experiment(
    scenario: Literal["clear_winner", "inconclusive_or_unsafe"] = "clear_winner",
    sessions: int = Query(default=300, ge=2, le=3000),
) -> StreamingResponse:
    async def events():
        batch_size = 20
        checkpoints = [*range(batch_size, sessions, batch_size), sessions]
        delay = min(0.3, 4.2 / max(1, len(checkpoints) - 1))
        rng = random.Random(2026)
        state = SimulationState()
        session_index = 0
        for batch_index, completed in enumerate(checkpoints):
            if batch_index:
                await asyncio.sleep(delay)
            while session_index < completed:
                step_simulation(state, session_index, rng, scenario=scenario)
                session_index += 1
            result = await asyncio.to_thread(
                evaluate_simulation,
                state,
                seed=2026,
                draws=5_000,
            )
            event_data = _build_stream_payload(result, sessions)
            yield f"data: {json.dumps(event_data, separators=(',', ':'))}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/skill/xray", response_model=SkillXrayResponse)
def skill_xray() -> SkillXrayResponse:
    repository_root = Path(__file__).resolve().parents[1]
    samples = repository_root / "skills" / "flagsmith-agent-canary" / "examples"
    error: str | None = None
    source: Literal["flagsmith-cli", "synthetic-offline"] = "synthetic-offline"
    raw_json = (samples / "flagsmith-xray-raw.json").read_text(encoding="utf-8").strip()
    projected_json = (samples / "flagsmith-xray-projected.json").read_text(
        encoding="utf-8"
    ).strip()
    raw_result = run_flagsmith_query(_FLAGS_QUERY)
    projected_result = run_flagsmith_query(_FLAGS_QUERY, _FLAGS_JQ)
    if raw_result.succeeded and projected_result.succeeded:
        try:
            json.loads(raw_result.output)
            json.loads(projected_result.output)
        except json.JSONDecodeError:
            error = "Flagsmith CLI output was not valid JSON; showing the offline sample."
        else:
            source = "flagsmith-cli"
            raw_json = raw_result.output.strip()
            projected_json = projected_result.output.strip()
    else:
        error = raw_result.error or projected_result.error
    try:
        import tiktoken

        encoding = tiktoken.get_encoding("cl100k_base")
    except (ImportError, OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(
            status_code=503,
            detail=f"tiktoken is unavailable: {type(exc).__name__}",
        ) from exc
    skill_path = repository_root / "skills" / "flagsmith-agent-canary" / "SKILL.md"
    try:
        skill_markdown = skill_path.read_text(encoding="utf-8")
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail="Unable to read the canary skill file"
        ) from exc
    raw_tokens = len(encoding.encode(raw_json))
    jq_tokens = len(encoding.encode(projected_json))
    savings_pct = (raw_tokens - jq_tokens) / raw_tokens * 100 if raw_tokens else 0.0
    return SkillXrayResponse(
        source=source,
        raw_json=raw_json,
        raw_tokens=raw_tokens,
        query_command=_FLAGS_QUERY_COMMAND,
        projected_json=projected_json,
        jq_tokens=jq_tokens,
        savings_pct=savings_pct,
        skill_markdown=skill_markdown,
        error=error,
    )


@app.post("/api/release/request", response_model=ReleaseRequestResponse)
def request_release(request: ReleaseRequest) -> ReleaseRequestResponse:
    thread_id, status = release_controller.request(request.experiment_id)
    return ReleaseRequestResponse(
        thread_id=thread_id,
        status=status,
        message=(
            "A human approval is required; no remote rollout has been executed."
            if status == "approval_required"
            else "LangGraph is unavailable; release remains fail-closed."
        ),
    )


@app.get("/api/release/{thread_id}", response_model=ReleaseStatusResponse)
def get_release(thread_id: str) -> ReleaseStatusResponse:
    status = release_controller.status(thread_id)
    messages = {
        "approval_required": "A human decision is required.",
        "approved": "Human approval recorded; no remote rollout was executed.",
        "rejected": "The release was rejected.",
        "not_found": "Release request not found.",
        "unavailable": "LangGraph is unavailable; release remains fail-closed.",
    }
    return ReleaseStatusResponse(
        thread_id=thread_id,
        status=status,
        message=messages[status],
    )


_release_audit_timestamps: dict[str, str] = {}


@app.post(
    "/api/release/approve",
    response_model=ReleaseApprovalResponse,
    response_model_exclude_none=True,
)
def approve_release(request: ReleaseApprovalRequest) -> ReleaseApprovalResponse:
    status = release_controller.decide(request.thread_id, request.approved)
    if status == "not_found":
        raise HTTPException(status_code=404, detail="Release request not found")
    messages = {
        "approval_required": "A human decision is still required.",
        "approved": "Human approval recorded; no remote rollout was executed.",
        "rejected": "The release was rejected.",
        "unavailable": "LangGraph is unavailable; release remains fail-closed.",
        "not_found": "Release request not found.",
    }
    response = ReleaseApprovalResponse(
        thread_id=request.thread_id,
        status=status,
        message=messages[status],
    )
    if status == "approved":
        response.cleanup_diff = _CLEANUP_DIFF
        response.pr_command = (
            'gh pr create --title "Promote candidate prompt after canary review" '
            '--body "Approved by the FuseRail HITL gate; applies the candidate prompt '
            'and removes the control variant."'
        )
        if request.thread_id not in _release_audit_timestamps:
            _release_audit_timestamps[request.thread_id] = (
                datetime.now(UTC).isoformat()
            )
        response.audit_timestamp = _release_audit_timestamps[request.thread_id]
    return response
