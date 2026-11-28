from __future__ import annotations

import uuid
from dataclasses import dataclass

from backend.config import Settings
from backend.flagsmith_client import FlagsmithClient, Mode
from backend.guardrails import GuardrailResult, inspect_input
from backend.llm_router import deterministic_response, respond
from backend.schemas import ChatRequest, ChatResponse, ExecutionStep


@dataclass
class SupportAgent:
    settings: Settings
    flagsmith: FlagsmithClient
    _local_kill_switch: bool = False

    @property
    def mode(self) -> Mode:
        return self.flagsmith.mode

    def flag_snapshot(self) -> dict[str, bool]:
        flags = self.flagsmith.snapshot()
        flags["kill_switch"] = flags["kill_switch"] or self._local_kill_switch
        return flags

    def set_kill_switch(self, enabled: bool) -> bool:
        self._local_kill_switch = enabled
        return self.flagsmith.refresh_now()

    def handle(self, request: ChatRequest) -> ChatResponse:
        session_id = request.session_id or str(uuid.uuid4())
        flags = self.flag_snapshot()
        result: GuardrailResult = inspect_input(
            request.message,
            request.scenario,
            pii_strict=flags["pii_strict"],
        )
        if result.prompt_injection:
            self._local_kill_switch = True
            self.flagsmith.refresh_now()
            flags["kill_switch"] = True
        kill_active = flags["kill_switch"]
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
