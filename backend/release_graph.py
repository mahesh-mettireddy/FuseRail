from __future__ import annotations

import uuid
from typing import NotRequired, TypedDict


class ReleaseState(TypedDict):
    experiment_id: str
    status: str
    approval: NotRequired[bool]


class ReleaseController:
    def __init__(self) -> None:
        self.available = False
        self._graph: object | None = None
        self._error = "LangGraph is not installed"
        self._states: dict[str, str] = {}
        try:
            from langgraph.checkpoint.memory import MemorySaver
            from langgraph.graph import END, START, StateGraph
            from langgraph.types import Command, interrupt
        except ImportError:
            return

        def approval_gate(state: ReleaseState) -> ReleaseState:
            approved = interrupt(
                {
                    "type": "production_release_approval",
                    "experiment_id": state["experiment_id"],
                    "message": "Approve the production rollout?",
                }
            )
            return {
                **state,
                "status": "approved" if approved.get("approved") else "rejected",
                "approval": bool(approved.get("approved")),
            }

        graph_builder = StateGraph(ReleaseState)
        graph_builder.add_node("approval_gate", approval_gate)
        graph_builder.add_edge(START, "approval_gate")
        graph_builder.add_edge("approval_gate", END)
        self._graph = graph_builder.compile(checkpointer=MemorySaver())
        self._command_type = Command
        self.available = True
        self._error = ""

    @property
    def error(self) -> str | None:
        return self._error or None

    def request(self, experiment_id: str) -> tuple[str, str]:
        thread_id = str(uuid.uuid4())
        if not self.available or self._graph is None:
            self._states[thread_id] = "unavailable"
            return thread_id, "unavailable"
        graph = self._graph
        result = graph.invoke(
            {"experiment_id": experiment_id, "status": "approval_required"},
            config={"configurable": {"thread_id": thread_id}},
        )
        status = "approval_required" if "__interrupt__" in result else result["status"]
        self._states[thread_id] = status
        return thread_id, status

    def status(self, thread_id: str) -> str:
        return self._states.get(thread_id, "not_found")

    def decide(self, thread_id: str, approved: bool) -> str:
        if self._states.get(thread_id) != "approval_required":
            return self.status(thread_id)
        if self._graph is None:
            self._states[thread_id] = "unavailable"
            return "unavailable"
        command = self._command_type(resume={"approved": approved})
        result = self._graph.invoke(command, config={"configurable": {"thread_id": thread_id}})
        status = str(result.get("status", "rejected"))
        self._states[thread_id] = status
        return status
