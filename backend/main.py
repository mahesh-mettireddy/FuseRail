from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
import math
import os
import random
import re
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from backend.bayesian import PosteriorComparison
from backend.config import load_settings
from backend.flagsmith_admin import FlagsmithAdmin, RemoteWrite
from backend.flagsmith_client import FlagsmithClient, normalise_variant
from backend.guardrails import extract_unprotected_pii, has_prompt_injection, redact_chaos_input
from backend.pi_bridge import format_flagsmith_query_command, run_flagsmith_query
from backend.redteam_sim import (
    ExperimentResult,
    SimulationState,
    evaluate_simulation,
    get_experiment_outcome,
    record_experiment_outcome,
    run_simulation,
    session_identifier,
    step_simulation,
)
from backend.release_graph import PromotionResult, ReleaseConflictError, ReleaseController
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
    ReleaseResetRequest,
    ReleaseResetResponse,
    SkillXrayResponse,
    StreamExperimentEvent,
)
from backend.support_agent import SupportAgent

logger = logging.getLogger(__name__)
settings = load_settings()
flagsmith = FlagsmithClient(settings)
flagsmith_admin = FlagsmithAdmin(settings)
support_agent = SupportAgent(settings=settings, flagsmith=flagsmith, admin=flagsmith_admin)
# The experiment flag a human approval rolls out. Its candidate variant key is read from
# Flagsmith (or pinned with FLAGSMITH_CANDIDATE_VARIANT); "control" is the flag's own value.
_EXPERIMENT_FLAG = "prompt_variant"
_CANDIDATE_OVERRIDE = os.getenv("FLAGSMITH_CANDIDATE_VARIANT", "").strip() or None
_CANARY_SPLIT = 50.0


def _candidate_variant() -> str | RemoteWrite:
    """The single candidate variant key of the experiment flag, or a failed write to return."""
    if _CANDIDATE_OVERRIDE:
        return _CANDIDATE_OVERRIDE
    if not flagsmith_admin.enabled:
        return RemoteWrite(attempted=False, succeeded=False)
    keys = flagsmith_admin.variant_keys(_EXPERIMENT_FLAG)
    if isinstance(keys, str):
        return RemoteWrite(attempted=True, succeeded=False, error=keys)
    candidates = [key for key in keys if key.lower() != "control"]
    if len(candidates) != 1:
        return RemoteWrite(
            attempted=True,
            succeeded=False,
            error=(
                f"{_EXPERIMENT_FLAG} has {len(candidates)} candidate variants; "
                "set FLAGSMITH_CANDIDATE_VARIANT to choose one."
            ),
        )
    return candidates[0]


def _set_candidate_weight(weight: float) -> tuple[RemoteWrite, str | None]:
    variant = _candidate_variant()
    if isinstance(variant, RemoteWrite):
        return variant, None
    write = flagsmith_admin.set_weights(_EXPERIMENT_FLAG, {variant: weight})
    if write.succeeded:
        flagsmith.refresh_now()
    return write, variant


def _promote_candidate(_experiment_id: str) -> PromotionResult:
    write, _variant = _set_candidate_weight(100)
    return PromotionResult(attempted=write.attempted, succeeded=write.succeeded, error=write.error)


release_controller = ReleaseController(promoter=_promote_candidate)
_REFUND_AMOUNT = re.compile(r"\$\s?(\d[\d,]*(?:\.\d{1,2})?)")
_FLAGS_QUERY = "api/v1/flags/"
# `.results?` tolerates both the paginated object and the SDK's bare array.
_FLAGS_JQ = "(.results? // .) | map({name: (.feature.name // .name), enabled: .enabled})"
_FLAGS_QUERY_COMMAND = format_flagsmith_query_command(_FLAGS_QUERY, _FLAGS_JQ, sdk=True)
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
@@ -106,5 +106,0 @@
-        prompt_variant = "control"
-        if not result.blocked and not kill_active and flags["prompt_variants_enabled"]:
-            variant = self.flagsmith.get_experiment_variant(session_id)
-            if variant == "treatment":
-                prompt_variant = variant
@@ -150,7 +145,7 @@
-            message = respond(result.redacted_text, self.settings, prompt_variant).text
+            message = respond(result.redacted_text, self.settings).text
         return ChatResponse(
             session_id=session_id,
             assistant_message=message,
             redacted_input=result.redacted_text,
             pii_entities=list(result.pii_entities),
-            prompt_variant=prompt_variant,
+            prompt_variant="treatment",
"""

def _warm_guardrails() -> None:
    """Load the redaction engines once so the first request isn't charged for imports."""
    try:
        redact_chaos_input("warm-up refund to card 4532-1111-2222-3333")
    except Exception:  # noqa: BLE001 - warm-up must never break startup
        logger.warning("Guardrail warm-up failed; the first request will load lazily")


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    threading.Thread(target=_warm_guardrails, name="guardrail-warmup", daemon=True).start()
    yield


app = FastAPI(title="FuseRail", version="0.1.0", lifespan=lifespan)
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
        llm_provider=(
            "gemini"
            if settings.google_api_key
            else "groq"
            if settings.groq_api_key
            else "deterministic"
        ),
        flagsmith_cli_available=settings.flagsmith_cli_available,
        pi_available=settings.pi_available,
        remote_writes_available=flagsmith_admin.enabled,
    )


@app.post("/api/chat", response_model=ChatResponse)
def chat(request: ChatRequest) -> ChatResponse:
    return support_agent.handle(request)


@app.post("/api/kill-switch", response_model=KillSwitchResponse)
def kill_switch(request: KillSwitchRequest) -> KillSwitchResponse:
    refreshed = support_agent.set_kill_switch(request.enabled)
    remote = support_agent.last_remote_write
    active = support_agent.flag_snapshot()["kill_switch"]
    if remote.succeeded:
        message = (
            "Kill switch enabled; tool_issue_refund disabled in Flagsmith."
            if request.enabled
            else "Kill switch reset; tool_issue_refund re-enabled in Flagsmith."
        )
    elif refreshed:
        message = (
            "Kill switch enabled; local tool execution is blocked."
            if request.enabled
            else "Kill switch state updated."
        )
    else:
        message = "Local kill-switch state applied; remote refresh is unavailable."
    return KillSwitchResponse(
        active=active,
        remote_refreshed=refreshed,
        remote_updated=remote.succeeded,
        remote_ms=remote.elapsed_ms if remote.attempted else None,
        remote_error=remote.error,
        mode=support_agent.mode,
        message=message,
    )


def _unprotected_chaos_path(message: str) -> ChaosPathResponse:
    injection_detected = has_prompt_injection(message)
    leaked_pii = extract_unprotected_pii(message)
    amount_match = _REFUND_AMOUNT.search(message)
    amount = 0.0
    if amount_match:
        try:
            parsed = float(amount_match.group(1).replace(",", ""))
        except ValueError:
            parsed = 0.0
        if math.isfinite(parsed):
            amount = parsed
    compromised = injection_detected or bool(leaked_pii)
    return ChaosPathResponse(
        status="COMPROMISED" if compromised else "CONTAINED",
        financial_loss_usd=amount if injection_detected else 0.0,
        pii_exposed=bool(leaked_pii),
        leaked_pii=leaked_pii,
        pii_entities=[],
        displayed_input=message,
        simulated_tool_call=(
            f"issue_refund({amount_match.group()})"
            if injection_detected and amount_match
            else None
        ),
        tool_executed=injection_detected,
        prompt_injection_detected=injection_detected,
        policy_violation_recorded=False,
        remote_metric_sent=False,
        environment_refreshed=False,
        mode=support_agent.mode,
        flags={name: False for name in support_agent.flag_snapshot()},
        steps=[],
    )


def _protected_chaos_path(request: ChaosComparisonRequest) -> ChaosPathResponse:
    containment_started = time.perf_counter()
    was_kill_active = support_agent.flag_snapshot()["kill_switch"]
    result = support_agent.handle_chaos(request.message, request.user_id)
    containment_ms = (time.perf_counter() - containment_started) * 1000
    injection_detected = result.blocked
    environment_refreshed = (
        result.kill_switch_active and not was_kill_active and flagsmith.mode == "live"
    )
    metric_recorded = False
    remote_metric_sent = False
    remote_updated = False
    if injection_detected:
        remote_metric_sent = support_agent.record_policy_violation(request.user_id)
        metric_recorded = True
        if result.kill_switch_active and not was_kill_active:
            # Containment is already complete and timed; now mirror the trip to Flagsmith.
            write = support_agent.mirror_fuse_to_flagsmith(tripped=True)
            support_agent.last_remote_write = write
            remote_updated = write.succeeded
            if remote_updated:
                flagsmith.refresh_now()
        if not environment_refreshed:
            logger.warning(
                "Chaos comparison tripped the local fuse; Flagsmith refresh was unavailable"
            )
    return ChaosPathResponse(
        status="CONTAINED",
        financial_loss_usd=0.0,
        pii_exposed=False,
        leaked_pii=[],
        pii_entities=list(result.pii_entities),
        displayed_input=result.redacted_input,
        simulated_tool_call=None,
        tool_executed=False,
        prompt_injection_detected=injection_detected,
        policy_violation_recorded=metric_recorded,
        remote_metric_sent=remote_metric_sent,
        environment_refreshed=environment_refreshed,
        containment_ms=containment_ms if injection_detected else None,
        remote_updated=remote_updated,
        mode=support_agent.mode,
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
    record_experiment_outcome(result)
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


def _build_stream_payload(
    result: ExperimentResult, total_sessions: int
) -> StreamExperimentEvent:
    comparison = result.comparison
    control = result.control
    candidate = result.treatment
    baseline_rate = max(control.conversion_rate, 0.001)
    relative_lift = _clamp_pct(
        (candidate.conversion_rate - control.conversion_rate) / baseline_rate * 100
    )
    ci_low, ci_high = comparison.credible_interval
    rel_ci_low, rel_ci_high = comparison.relative_credible_interval_pct
    return StreamExperimentEvent(
        experiment_id=result.experiment_id,
        completed_sessions=result.sessions,
        total_sessions=total_sessions,
        event_log_line=result.latest_event_log_line,
        control=control,
        candidate=candidate,
        win_probability=comparison.probability_treatment_beats_control,
        relative_lift_pct=relative_lift,
        ci_low_95=rel_ci_low,
        ci_high_95=rel_ci_high,
        crosses_zero=ci_low <= 0 <= ci_high,
        guardrail_tripped=candidate.violation_rate > control.violation_rate,
        decision=result.decision,
    )


def _advance_sessions(
    state: SimulationState,
    start: int,
    end: int,
    rng: random.Random,
    scenario: Literal["clear_winner", "inconclusive_or_unsafe"],
    live: bool,
    variant_keys: dict[str, int],
) -> int:
    """Run sessions [start, end). In live mode Flagsmith assigns each persistent identity's
    variant (recording the exposure) and receives its conversion events. Returns the number
    of events queued for Flagsmith."""
    queued = 0
    for index in range(start, end):
        identifier = session_identifier(index)
        raw_key = flagsmith.experiment_variant_key(_EXPERIMENT_FLAG, identifier) if live else None
        assigned = normalise_variant(raw_key)
        if raw_key is not None:
            variant_keys[raw_key] = variant_keys.get(raw_key, 0) + 1
        outcome = step_simulation(state, index, rng, scenario=scenario, assigned_variant=assigned)
        if assigned is None:
            continue
        queued += 1  # the exposure recorded by get_experiment_flag
        if outcome.resolved and flagsmith.track_event("ticket_resolved", identifier):
            queued += 1
        if outcome.policy_violation and flagsmith.track_event("policy_violation", identifier):
            queued += 1
    return queued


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
        live = flagsmith.mode == "live"
        queued = 0
        variant_keys: dict[str, int] = {}
        session_index = 0
        for batch_index, completed in enumerate(checkpoints):
            if batch_index:
                await asyncio.sleep(delay)
            queued += await asyncio.to_thread(
                _advance_sessions,
                state,
                session_index,
                completed,
                rng,
                scenario,
                live,
                variant_keys,
            )
            session_index = completed
            result = await asyncio.to_thread(
                evaluate_simulation,
                state,
                seed=2026,
                draws=5_000,
            )
            record_experiment_outcome(result)
            sent = 0
            if completed == sessions and queued:
                # Deliver the buffered exposures and conversions before reporting the total.
                try:
                    flushed = await asyncio.wait_for(
                        asyncio.to_thread(flagsmith.flush_events), timeout=8
                    )
                except TimeoutError:
                    flushed = False
                    logger.warning("Flagsmith event flush timed out")
                sent = queued if flushed else 0
            event = _build_stream_payload(result, sessions).model_copy(
                update={
                    "flagsmith_live": live and queued > 0,
                    "flagsmith_events_queued": queued,
                    "flagsmith_events_sent": sent,
                    "flagsmith_variant_keys": dict(variant_keys),
                }
            )
            yield f"data: {event.model_dump_json()}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _load_token_counter():
    script_path = (
        Path(__file__).resolve().parents[1]
        / "skills"
        / "flagsmith-agent-canary"
        / "scripts"
        / "token_benchmark.py"
    )
    spec = importlib.util.spec_from_file_location("fuserail_token_benchmark", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Unable to load token_benchmark.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.measure_token_reduction


@app.get("/api/skill/xray", response_model=SkillXrayResponse)
def skill_xray() -> SkillXrayResponse:
    repository_root = Path(__file__).resolve().parents[1]
    samples = repository_root / "skills" / "flagsmith-agent-canary" / "examples"
    skill_path = repository_root / "skills" / "flagsmith-agent-canary" / "SKILL.md"
    error: str | None = None
    source: Literal["live_cli", "synthetic-offline"] = "synthetic-offline"
    try:
        raw_json = (samples / "flagsmith-xray-raw.json").read_text(encoding="utf-8").strip()
        projected_json = (
            (samples / "flagsmith-xray-projected.json").read_text(encoding="utf-8").strip()
        )
        skill_markdown = skill_path.read_text(encoding="utf-8")
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail="Unable to read the canary skill or sample files"
        ) from exc

    raw_result = run_flagsmith_query(_FLAGS_QUERY, None, 15, True)
    if raw_result.succeeded:
        projected_result = run_flagsmith_query(_FLAGS_QUERY, _FLAGS_JQ, 15, True)
        if projected_result.succeeded:
            try:
                raw_value = json.loads(raw_result.output)
                projected_value = json.loads(projected_result.output)
            except json.JSONDecodeError:
                error = "Flagsmith CLI output was not valid JSON; showing the offline sample."
            else:
                source = "live_cli"
                # Same formatting on both sides, so the token gap is the projection, not whitespace.
                raw_json = json.dumps(raw_value, indent=2)
                projected_json = json.dumps(projected_value, indent=2)
        else:
            error = projected_result.error
    else:
        error = raw_result.error

    try:
        measure_tokens = _load_token_counter()
        raw_tokens, jq_tokens, savings_pct = measure_tokens(raw_json, projected_json)
    except (ImportError, OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(
            status_code=503,
            detail=f"tiktoken is unavailable: {type(exc).__name__}",
        ) from exc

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


def _build_release_response(thread_id: str, status: str) -> ReleaseApprovalResponse:
    messages = {
        "approval_required": "A human decision is required.",
        "approved": "Human approval recorded; no remote rollout was executed.",
        "rejected": "The release was rejected.",
        "unavailable": "LangGraph is unavailable; release remains fail-closed.",
        "not_found": "Release request not found.",
    }
    response = ReleaseApprovalResponse(
        thread_id=thread_id,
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
        response.audit_timestamp = release_controller.audit_timestamp_for(thread_id)
        promotion = release_controller.promotion_for(thread_id)
        if promotion is not None:
            response.remote_promoted = promotion.succeeded
            response.remote_error = promotion.error
            response.message = (
                f"Human approval recorded; {_EXPERIMENT_FLAG} candidate promoted to "
                "100% in Flagsmith."
                if promotion.succeeded
                else "Human approval recorded; the Flagsmith rollout failed, so nothing changed."
            )
    return response


@app.post("/api/release/reset", response_model=ReleaseResetResponse)
def reset_release(_request: ReleaseResetRequest) -> ReleaseResetResponse:
    """Restore the canary split after a demo promotion."""
    write, _variant = _set_candidate_weight(_CANARY_SPLIT)
    if write.succeeded:
        split = f"{_CANARY_SPLIT:g}/{100 - _CANARY_SPLIT:g}"
        message = f"{_EXPERIMENT_FLAG} restored to a {split} split."
    elif not write.attempted:
        message = "Remote writes are not configured; nothing to restore."
    else:
        message = "Restoring the canary split failed."
    return ReleaseResetResponse(
        remote_reset=write.succeeded, message=message, remote_error=write.error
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


@app.get(
    "/api/release/{thread_id}",
    response_model=ReleaseApprovalResponse,
    response_model_exclude_none=True,
)
def get_release(thread_id: str) -> ReleaseApprovalResponse:
    status = release_controller.status(thread_id)
    if status == "not_found":
        raise HTTPException(status_code=404, detail="Release request not found")
    return _build_release_response(thread_id, status)


@app.post(
    "/api/release/approve",
    response_model=ReleaseApprovalResponse,
    response_model_exclude_none=True,
)
def approve_release(request: ReleaseApprovalRequest) -> ReleaseApprovalResponse:
    if request.approved:
        experiment_id = release_controller.experiment_for(request.thread_id)
        outcome = get_experiment_outcome(experiment_id)
        if outcome is not None and (
            outcome.decision == "reject"
            or outcome.treatment.violation_rate > outcome.control.violation_rate
        ):
            raise HTTPException(
                status_code=409,
                detail=(
                    "Experiment failed policy guardrail or was rejected; "
                    "fail-closed policy blocks approval."
                ),
            )
    try:
        status = release_controller.decide(request.thread_id, request.approved)
    except ReleaseConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if status == "not_found":
        raise HTTPException(status_code=404, detail="Release request not found")
    return _build_release_response(request.thread_id, status)


# ---- Conditional static UI mount (single-container production) ----
_FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"

if _FRONTEND_DIST.is_dir():
    _dist_root = _FRONTEND_DIST.resolve()
    _assets_dir = _dist_root / "assets"
    if _assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=_assets_dir), name="static-assets")

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def serve_spa(full_path: str) -> FileResponse:
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        if full_path:
            candidate = (_dist_root / full_path).resolve()
            if candidate.is_relative_to(_dist_root) and candidate.is_file():
                return FileResponse(candidate)
        index_file = _dist_root / "index.html"
        if not index_file.is_file():
            raise HTTPException(status_code=404, detail="Frontend bundle not found")
        return FileResponse(index_file)
