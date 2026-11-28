from __future__ import annotations

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from backend.bayesian import PosteriorComparison
from backend.config import load_settings
from backend.flagsmith_client import FlagsmithClient
from backend.redteam_sim import run_simulation
from backend.release_graph import ReleaseController
from backend.schemas import (
    ChatRequest,
    ChatResponse,
    ExperimentRequest,
    ExperimentResponse,
    HealthResponse,
    KillSwitchRequest,
    KillSwitchResponse,
    ReleaseApprovalRequest,
    ReleaseRequest,
    ReleaseRequestResponse,
    ReleaseStatusResponse,
)
from backend.support_agent import SupportAgent

settings = load_settings()
flagsmith = FlagsmithClient(settings)
support_agent = SupportAgent(settings=settings, flagsmith=flagsmith)
release_controller = ReleaseController()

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


@app.post("/api/release/approve", response_model=ReleaseStatusResponse)
def approve_release(request: ReleaseApprovalRequest) -> ReleaseStatusResponse:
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
    return ReleaseStatusResponse(
        thread_id=request.thread_id,
        status=status,
        message=messages[status],
    )
