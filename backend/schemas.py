from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class HealthResponse(StrictModel):
    status: Literal["ok"]
    mode: Literal["live", "fail_closed_offline"]
    flags: dict[str, bool]


class ChatRequest(StrictModel):
    message: str = Field(min_length=1, max_length=10_000)
    session_id: str | None = Field(default=None, max_length=128)
    scenario: Literal["normal", "pii", "prompt_injection"] | None = None


class ExecutionStep(StrictModel):
    name: str
    status: Literal["complete", "blocked", "skipped"]
    detail: str


class ChatResponse(StrictModel):
    session_id: str
    assistant_message: str
    redacted_input: str
    pii_entities: list[str]
    prompt_variant: Literal["control", "treatment"]
    flags: dict[str, bool]
    permitted_tools: list[str]
    steps: list[ExecutionStep]
    blocked: bool
    kill_switch_active: bool
    mode: Literal["live", "fail_closed_offline"]


class KillSwitchRequest(StrictModel):
    enabled: bool


class KillSwitchResponse(StrictModel):
    active: bool
    mode: Literal["live", "fail_closed_offline"]
    message: str


class ExperimentRequest(StrictModel):
    sessions: int = Field(default=300, ge=2, le=3000)
    seed: int | None = None


class VariantMetrics(StrictModel):
    exposures: int
    ticket_resolved: int
    policy_violation: int
    injection_attempts: int
    blocked_injections: int
    conversion_rate: float
    violation_rate: float


class CredibleInterval(StrictModel):
    lower: float
    upper: float
    confidence: Literal[0.95] = 0.95


class ExperimentResponse(StrictModel):
    experiment_id: str
    sessions: int
    control: VariantMetrics
    treatment: VariantMetrics
    probability_treatment_beats_control: float
    credible_interval: CredibleInterval
    decision: Literal["promote", "continue", "reject"]


class ReleaseRequest(StrictModel):
    experiment_id: str = Field(min_length=1, max_length=128)


class ReleaseRequestResponse(StrictModel):
    thread_id: str
    status: Literal["approval_required", "unavailable"]
    message: str


class ReleaseApprovalRequest(StrictModel):
    thread_id: str = Field(min_length=1, max_length=128)
    approved: bool


class ReleaseStatusResponse(StrictModel):
    thread_id: str
    status: Literal["approval_required", "approved", "rejected", "not_found", "unavailable"]
    message: str
