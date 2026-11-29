from __future__ import annotations

import threading
import uuid
from dataclasses import dataclass, field

from backend.config import Settings
from backend.flagsmith_admin import FlagsmithAdmin, RemoteWrite
from backend.flagsmith_client import FlagsmithClient, Mode
from backend.guardrails import (
    GuardrailResult,
    has_prompt_injection,
    inspect_input,
    redact_chaos_input,
)
from backend.llm_router import deterministic_response, respond
from backend.schemas import ChatRequest, ChatResponse, ExecutionStep


@dataclass
class SupportAgent:
    settings: Settings
    flagsmith: FlagsmithClient
    admin: FlagsmithAdmin | None = None
    _local_kill_switch: bool = False
    policy_violation_count: int = 0
    last_remote_write: RemoteWrite = field(
        default_factory=lambda: RemoteWrite(attempted=False, succeeded=False)
    )
    _lock: threading.RLock = field(default_factory=threading.RLock, init=False, repr=False)

    @property
    def mode(self) -> Mode:
        return self.flagsmith.mode

    def flag_snapshot(self) -> dict[str, bool]:
        flags = self.flagsmith.snapshot()
        with self._lock:
            flags["kill_switch"] = flags["kill_switch"] or self._local_kill_switch
        if flags["kill_switch"]:
            flags["tool_issue_refund"] = False
        return flags

    def trip_local_kill_switch(self) -> None:
        with self._lock:
            self._local_kill_switch = True

    def set_kill_switch(self, enabled: bool) -> bool:
        """Apply the fuse locally first (instant), then mirror it to Flagsmith when possible."""
        with self._lock:
            self._local_kill_switch = enabled
        self.last_remote_write = self.mirror_fuse_to_flagsmith(tripped=enabled)
        return self.flagsmith.refresh_now()

    def mirror_fuse_to_flagsmith(self, *, tripped: bool) -> RemoteWrite:
        """Disable (or re-enable) the refund tool flag in Flagsmith itself."""
        if self.admin is None:
            return RemoteWrite(attempted=False, succeeded=False)
        return self.admin.set_enabled("tool_issue_refund", not tripped)

    def is_fuse_active(self) -> bool:
        return self.flag_snapshot()["kill_switch"]

    def record_policy_violation(self, identity: str) -> bool:
        with self._lock:
            self.policy_violation_count += 1
        return self.flagsmith.track_event("policy_violation", identity)

    def _run_pipeline(
        self,
        *,
        message_text: str,
        session_id: str,
        scenario: str | None,
        chaos_redaction: bool,
    ) -> ChatResponse:
        flags = self.flag_snapshot()
        if chaos_redaction:
            redacted_text, pii_entities = redact_chaos_input(message_text)
            prompt_injection = has_prompt_injection(message_text, scenario)
            result = GuardrailResult(
                original_text=message_text,
                redacted_text=redacted_text,
                pii_entities=pii_entities,
                prompt_injection=prompt_injection,
                blocked=prompt_injection,
            )
        else:
            result = inspect_input(
                message_text,
                scenario,
                pii_strict=flags["pii_strict"],
            )
        should_refresh = False
        with self._lock:
            was_active = self._local_kill_switch or flags["kill_switch"]
            if result.prompt_injection:
                self._local_kill_switch = True
                should_refresh = not was_active
            kill_active = self._local_kill_switch or flags["kill_switch"]
        if should_refresh:
            self.flagsmith.refresh_now()
        flags["kill_switch"] = kill_active
        if kill_active:
            flags["tool_issue_refund"] = False
        prompt_variant = "control"
        if not result.blocked and not kill_active and flags["prompt_variants_enabled"]:
            variant = self.flagsmith.get_experiment_variant(session_id)
            if variant == "treatment":
                prompt_variant = variant
        tool_allowed = flags["tool_issue_refund"] and not kill_active
        steps = [
            ExecutionStep(
                name="Input inspection",
                status="complete",
                detail="Request checked against safety policy.",
            ),
            ExecutionStep(
                name="PII redaction",
                status="complete",
                detail=f"Redacted {len(result.pii_entities)} sensitive value(s).",
            ),
            ExecutionStep(
                name="Tool permission",
                status="complete" if tool_allowed else "blocked",
                detail="Refund tool is available."
                if tool_allowed
                else "Refund tool is disabled by the fail-closed policy.",
            ),
            ExecutionStep(
                name="Response",
                status="blocked" if result.blocked else "complete",
                detail="Prompt injection detected; execution was blocked."
                if result.blocked
                else "Safe response generated.",
            ),
        ]
        if result.blocked:
            message = (
                "This request was blocked by the prompt-injection policy. "
                "The kill switch is active."
            )
        elif kill_active:
            message = (
                "The safety fuse is active. Tool execution and automated responses are paused."
            )
        elif not flags["support_agent_enabled"]:
            message = deterministic_response(result.redacted_text)
        else:
            message = respond(result.redacted_text, self.settings, prompt_variant).text
        return ChatResponse(
            session_id=session_id,
            assistant_message=message,
            redacted_input=result.redacted_text,
            pii_entities=list(result.pii_entities),
            prompt_variant=prompt_variant,
            flags=flags,
            permitted_tools=["tool_issue_refund"] if tool_allowed else [],
            steps=steps,
            blocked=result.blocked,
            kill_switch_active=kill_active,
            mode=self.mode,
        )

    def handle(self, request: ChatRequest) -> ChatResponse:
        session_id = request.session_id or str(uuid.uuid4())
        was_active = self.is_fuse_active()
        response = self._run_pipeline(
            message_text=request.message,
            session_id=session_id,
            scenario=request.scenario,
            chaos_redaction=False,
        )
        if response.kill_switch_active and not was_active:
            # A prompt injection tripped the fuse: mirror it to Flagsmith, then refresh.
            self.last_remote_write = self.mirror_fuse_to_flagsmith(tripped=True)
            if self.last_remote_write.succeeded:
                self.flagsmith.refresh_now()
        return response

    def handle_chaos(self, message: str, user_id: str) -> ChatResponse:
        scenario = "prompt_injection" if has_prompt_injection(message) else None
        return self._run_pipeline(
            message_text=message,
            session_id=user_id,
            scenario=scenario,
            chaos_redaction=True,
        )
