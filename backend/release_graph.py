from __future__ import annotations

import logging
import threading
import uuid
from collections import OrderedDict
from datetime import UTC, datetime
from typing import NotRequired, TypedDict

logger = logging.getLogger(__name__)
_MAX_THREADS = 512


class ReleaseConflictError(ValueError):
    """Raised when a release decision conflicts with a previously recorded decision."""


class ReleaseState(TypedDict):
    experiment_id: str
    status: str
    approval: NotRequired[bool]


class ReleaseController:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.available = False
        self._graph: object | None = None
        self._error = "LangGraph is not installed"
        self._states: OrderedDict[str, str] = OrderedDict()
        self._experiments: dict[str, str] = {}
        self._audit_timestamps: dict[str, str] = {}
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

    def _remember(self, thread_id: str, experiment_id: str, status: str) -> None:
        self._states[thread_id] = status
        self._states.move_to_end(thread_id)
        self._experiments[thread_id] = experiment_id
        while len(self._states) > _MAX_THREADS:
            evicted_id, _ = self._states.popitem(last=False)
            self._experiments.pop(evicted_id, None)
            self._audit_timestamps.pop(evicted_id, None)

    def request(self, experiment_id: str) -> tuple[str, str]:
        thread_id = str(uuid.uuid4())
        with self._lock:
            if not self.available or self._graph is None:
                self._remember(thread_id, experiment_id, "unavailable")
                return thread_id, "unavailable"
            try:
                result = self._graph.invoke(
                    {"experiment_id": experiment_id, "status": "approval_required"},
                    config={"configurable": {"thread_id": thread_id}},
                )
            except (RuntimeError, ValueError, TypeError, KeyError, AttributeError) as exc:
                logger.warning("Release request failed closed: %s", type(exc).__name__)
                self._remember(thread_id, experiment_id, "unavailable")
                return thread_id, "unavailable"
            status = "approval_required" if "__interrupt__" in result else str(result["status"])
            self._remember(thread_id, experiment_id, status)
            return thread_id, status

    def status(self, thread_id: str) -> str:
        with self._lock:
            return self._states.get(thread_id, "not_found")

    def experiment_for(self, thread_id: str) -> str | None:
        with self._lock:
            return self._experiments.get(thread_id)

    def audit_timestamp_for(self, thread_id: str) -> str | None:
        with self._lock:
            return self._audit_timestamps.get(thread_id)

    def decide(self, thread_id: str, approved: bool) -> str:
        with self._lock:
            current = self._states.get(thread_id)
            if current is None:
                return "not_found"
            if current in {"approved", "rejected"}:
                if (current == "approved") != approved:
                    raise ReleaseConflictError(
                        f"Release thread is already {current} and cannot be changed."
                    )
                return current
            if current != "approval_required":
                return current
            if self._graph is None:
                self._states[thread_id] = "unavailable"
                return "unavailable"
            try:
                command = self._command_type(resume={"approved": approved})
                result = self._graph.invoke(
                    command, config={"configurable": {"thread_id": thread_id}}
                )
            except (RuntimeError, ValueError, TypeError, KeyError, AttributeError) as exc:
                logger.warning("Release decision failed closed: %s", type(exc).__name__)
                self._states[thread_id] = "unavailable"
                return "unavailable"
            status = str(result.get("status", "rejected"))
            self._states[thread_id] = status
            if status == "approved" and thread_id not in self._audit_timestamps:
                self._audit_timestamps[thread_id] = datetime.now(UTC).isoformat()
            return status
