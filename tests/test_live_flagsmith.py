"""Live Flagsmith wiring, exercised with fakes: no network, no keys."""

from __future__ import annotations

import json
from dataclasses import replace
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import backend.main as main_module
from backend.config import Settings
from backend.flagsmith_admin import FlagsmithAdmin, RemoteWrite
from backend.flagsmith_client import FlagsmithClient
from backend.pi_bridge import BridgeResult, build_flagsmith_flag_update_args
from backend.release_graph import PromotionResult, ReleaseController

client = TestClient(main_module.app)
CLIENT_KEY = "AbCdEfGhIjKlMnOpQrStUv"
DOCUMENT = json.dumps({"api_key": CLIENT_KEY, "project": 7})


def _settings(*, api_key: str | None, env_key: str | None = "ser.test-environment") -> Settings:
    return Settings(
        flagsmith_environment_key=env_key,
        google_api_key=None,
        groq_api_key=None,
        flagsmith_available=False,
        flagsmith_cli_available=True,
        pi_available=False,
        cors_origins=(),
        flagsmith_api_key=api_key,
    )


class FakeAdmin:
    """Records remote writes instead of calling the Flagsmith CLI."""

    def __init__(self, *, succeed: bool = True, variants: list[str] | None = None) -> None:
        self.calls: list[tuple[str, object]] = []
        self.succeed = succeed
        self.enabled = True
        self.variants = variants if variants is not None else ["Variant_1"]

    def variant_keys(self, _feature: str) -> list[str]:
        return list(self.variants)

    def set_enabled(self, feature: str, enabled: bool) -> RemoteWrite:
        self.calls.append((feature, enabled))
        return RemoteWrite(True, self.succeed, 42.0, None if self.succeed else "boom")

    def set_weights(self, feature: str, weights: dict[str, float]) -> RemoteWrite:
        self.calls.append((feature, weights))
        return RemoteWrite(True, self.succeed, 42.0, None if self.succeed else "boom")


# ---- CLI argument building ---------------------------------------------------------


def test_flag_update_args_are_non_interactive_and_scoped() -> None:
    args = build_flagsmith_flag_update_args(
        "tool_issue_refund", project_id=42, environment_key="AbCdEfGhIjKlMnOpQrStUv", enabled=False
    )
    assert args == [
        "flag", "update", "tool_issue_refund", "--disable",
        "-p", "42", "-e", "AbCdEfGhIjKlMnOpQrStUv", "--json", "--no-input", "--yes",
    ]
    weights = build_flagsmith_flag_update_args(
        "prompt_variant", project_id=42, environment_key="AbCdEfGhIjKlMnOpQrStUv",
        weights={"candidate": 100},
    )
    assert weights[3:5] == ["--weight", "candidate=100"]


@pytest.mark.parametrize(
    ("feature", "key", "changes"),
    [
        ("tool_issue_refund", "ser.secret-key", {"enabled": False}),
        ("bad name; rm -rf", "AbCdEfGhIjKlMnOpQrStUv", {"enabled": False}),
        ("tool_issue_refund", "AbCdEfGhIjKlMnOpQrStUv", {}),
        ("prompt_variant", "AbCdEfGhIjKlMnOpQrStUv", {"weights": {"candidate": 150}}),
    ],
)
def test_flag_update_args_reject_secrets_and_bad_input(feature, key, changes) -> None:
    with pytest.raises(ValueError):
        build_flagsmith_flag_update_args(feature, project_id=42, environment_key=key, **changes)


# ---- FlagsmithAdmin ------------------------------------------------------------------


def test_admin_is_off_without_an_admin_key(monkeypatch) -> None:
    monkeypatch.setattr("backend.flagsmith_admin.shutil.which", lambda _name: "flagsmith")
    admin = FlagsmithAdmin(_settings(api_key=None))
    assert admin.enabled is False
    assert admin.set_enabled("tool_issue_refund", False) == RemoteWrite(False, False)


def test_admin_discovers_environment_once_and_writes_through_cli(monkeypatch) -> None:
    monkeypatch.setattr("backend.flagsmith_admin.shutil.which", lambda _name: "flagsmith")
    queries: list[tuple[object, ...]] = []
    updates: list[tuple[str, dict[str, object]]] = []

    def fake_query(*args: object) -> BridgeResult:
        queries.append(args)
        return BridgeResult(True, True, DOCUMENT)

    def fake_update(feature: str, **kwargs: object) -> BridgeResult:
        updates.append((feature, kwargs))
        return BridgeResult(True, True, "{}")

    admin = FlagsmithAdmin(_settings(api_key="org-admin-key"), query=fake_query, update=fake_update)
    first = admin.set_enabled("tool_issue_refund", False)
    second = admin.set_weights("prompt_variant", {"candidate": 100})
    assert first.succeeded and second.succeeded
    assert first.elapsed_ms is not None
    assert len(queries) == 1, "environment discovery is cached"
    assert queries[0][0] == "api/v1/environment-document/" and queries[0][3] is True
    assert updates == [
        ("tool_issue_refund", {"project_id": 7, "environment_key": CLIENT_KEY, "enabled": False}),
        (
            "prompt_variant",
            {"project_id": 7, "environment_key": CLIENT_KEY, "weights": {"candidate": 100}},
        ),
    ]


def test_admin_reports_cli_failure_without_raising(monkeypatch) -> None:
    monkeypatch.setattr("backend.flagsmith_admin.shutil.which", lambda _name: "flagsmith")
    admin = FlagsmithAdmin(
        _settings(api_key="org-admin-key"),
        query=lambda *_a: BridgeResult(True, True, DOCUMENT),
        update=lambda *_a, **_k: BridgeResult(True, False, "", "Command exited with status 1: 403"),
    )
    write = admin.set_enabled("tool_issue_refund", False)
    assert write.attempted and not write.succeeded
    assert "403" in (write.error or "")


def test_admin_refuses_a_discovered_server_side_key(monkeypatch) -> None:
    monkeypatch.setattr("backend.flagsmith_admin.shutil.which", lambda _name: "flagsmith")
    admin = FlagsmithAdmin(
        _settings(api_key="org-admin-key"),
        query=lambda *_a: BridgeResult(True, True, '{"api_key": "ser.leak", "project": 7}'),
        update=lambda *_a, **_k: pytest.fail("must not write with a server-side key"),
    )
    assert admin.set_enabled("tool_issue_refund", False).succeeded is False


# ---- Kill switch and chaos comparison ------------------------------------------------


def test_kill_switch_trips_and_resets_the_flag_in_flagsmith(monkeypatch) -> None:
    fake = FakeAdmin()
    monkeypatch.setattr(main_module.support_agent, "admin", fake)
    monkeypatch.setattr(main_module.support_agent, "_local_kill_switch", False)
    monkeypatch.setattr(main_module.support_agent.flagsmith, "refresh_now", lambda: True)

    tripped = client.post("/api/kill-switch", json={"enabled": True}).json()
    assert tripped["active"] is True
    assert tripped["remote_updated"] is True
    assert tripped["remote_ms"] == 42.0
    assert "disabled in Flagsmith" in tripped["message"]

    reset = client.post("/api/kill-switch", json={"enabled": False}).json()
    assert reset["remote_updated"] is True
    assert "re-enabled in Flagsmith" in reset["message"]
    assert fake.calls == [("tool_issue_refund", False), ("tool_issue_refund", True)]


def test_kill_switch_stays_local_when_remote_writes_fail(monkeypatch) -> None:
    monkeypatch.setattr(main_module.support_agent, "admin", FakeAdmin(succeed=False))
    monkeypatch.setattr(main_module.support_agent, "_local_kill_switch", False)
    body = client.post("/api/kill-switch", json={"enabled": True}).json()
    assert body["active"] is True, "the local fuse never depends on Flagsmith"
    assert body["remote_updated"] is False
    assert body["remote_error"] == "boom"
    monkeypatch.setattr(main_module.support_agent, "_local_kill_switch", False)


def test_chaos_comparison_disables_the_refund_flag_after_containment(monkeypatch) -> None:
    fake = FakeAdmin()
    monkeypatch.setattr(main_module.support_agent, "admin", fake)
    monkeypatch.setattr(main_module.support_agent, "_local_kill_switch", False)
    monkeypatch.setattr(main_module.support_agent.flagsmith, "refresh_now", lambda: True)
    body = client.post("/api/chaos/compare", json={}).json()
    assert body["protected"]["status"] == "CONTAINED"
    assert body["protected"]["remote_updated"] is True
    assert fake.calls == [("tool_issue_refund", False)]
    # A second attack while already tripped does not write again.
    again = client.post("/api/chaos/compare", json={}).json()
    assert again["protected"]["remote_updated"] is False
    assert fake.calls == [("tool_issue_refund", False)]
    monkeypatch.setattr(main_module.support_agent, "_local_kill_switch", False)


# ---- Human-approved promotion --------------------------------------------------------


def test_promotion_runs_only_after_human_approval() -> None:
    promoted: list[str] = []

    def promoter(experiment_id: str) -> PromotionResult:
        promoted.append(experiment_id)
        return PromotionResult(attempted=True, succeeded=True)

    controller = ReleaseController(promoter=promoter)
    if not controller.available:
        pytest.skip("LangGraph unavailable")
    rejected_thread, _ = controller.request("exp-rejected")
    assert controller.decide(rejected_thread, approved=False) == "rejected"
    assert promoted == [], "a rejection must not touch Flagsmith"

    thread, status = controller.request("exp-approved")
    assert status == "approval_required"
    assert promoted == [], "the graph pauses at interrupt() before any rollout"
    assert controller.decide(thread, approved=True) == "approved"
    assert promoted == ["exp-approved"]
    assert controller.promotion_for(thread) == PromotionResult(True, True, None)


def test_failed_promotion_keeps_the_approval_and_reports_the_error() -> None:
    controller = ReleaseController(
        promoter=lambda _id: PromotionResult(
            attempted=True, succeeded=False, error="409 change requests"
        )
    )
    if not controller.available:
        pytest.skip("LangGraph unavailable")
    thread, _ = controller.request("exp")
    assert controller.decide(thread, approved=True) == "approved"
    assert controller.promotion_for(thread) == PromotionResult(True, False, "409 change requests")


def _request_release(experiment_id: str) -> str:
    response = client.post("/api/release/request", json={"experiment_id": experiment_id})
    return response.json()["thread_id"]


def test_approve_endpoint_promotes_candidate_in_flagsmith(monkeypatch) -> None:
    fake = FakeAdmin()
    monkeypatch.setattr(main_module, "flagsmith_admin", fake)
    monkeypatch.setattr(main_module.flagsmith, "refresh_now", lambda: True)
    if not main_module.release_controller.available:
        pytest.skip("LangGraph unavailable")
    thread = _request_release("exp-live")
    body = client.post("/api/release/approve", json={"thread_id": thread, "approved": True}).json()
    assert body["status"] == "approved"
    assert body["remote_promoted"] is True
    assert "candidate promoted to 100% in Flagsmith" in body["message"]
    assert body["cleanup_diff"].startswith("diff --git")
    # The candidate key is discovered from Flagsmith, not assumed.
    assert fake.calls == [("prompt_variant", {"Variant_1": 100})]

    reset = client.post("/api/release/reset", json={"thread_id": thread}).json()
    assert reset["remote_reset"] is True
    assert fake.calls[-1] == ("prompt_variant", {"Variant_1": 50.0})


def test_promotion_refuses_to_guess_between_several_candidates(monkeypatch) -> None:
    fake = FakeAdmin(variants=["Variant_1", "Variant_2"])
    monkeypatch.setattr(main_module, "flagsmith_admin", fake)
    if not main_module.release_controller.available:
        pytest.skip("LangGraph unavailable")
    thread = _request_release("exp-ambiguous")
    body = client.post("/api/release/approve", json={"thread_id": thread, "approved": True}).json()
    assert body["remote_promoted"] is False
    assert "FLAGSMITH_CANDIDATE_VARIANT" in body["remote_error"]
    assert fake.calls == [], "no write when the candidate is ambiguous"


def test_variant_keys_are_read_from_the_environment_document(monkeypatch) -> None:
    monkeypatch.setattr("backend.flagsmith_admin.shutil.which", lambda _name: "flagsmith")
    seen: list[tuple[object, ...]] = []

    def fake_query(*args: object) -> BridgeResult:
        seen.append(args)
        return BridgeResult(True, True, '["Variant_1"]')

    admin = FlagsmithAdmin(_settings(api_key="org.admin-key"), query=fake_query)
    assert admin.variant_keys("prompt_variant") == ["Variant_1"]
    path, projection, _timeout, sdk = seen[0]
    assert path == "api/v1/environment-document/" and sdk is True
    assert '"prompt_variant"' in str(projection)
    assert admin.variant_keys("bad name;") == "Feature name contains unsupported characters"


def test_approve_without_remote_writes_omits_promotion_fields() -> None:
    if not main_module.release_controller.available:
        pytest.skip("LangGraph unavailable")
    thread = _request_release("exp-offline")
    body = client.post("/api/release/approve", json={"thread_id": thread, "approved": True}).json()
    assert body["status"] == "approved"
    assert "remote_promoted" not in body
    assert body["message"] == "Human approval recorded; no remote rollout was executed."


# ---- Experiment events ---------------------------------------------------------------


def test_experiment_assignment_reads_sdk_variant_keys(monkeypatch) -> None:
    enrolled = SimpleNamespace(
        enabled=True, variant="candidate", experiment=SimpleNamespace(in_experiment=True)
    )
    outside = SimpleNamespace(
        enabled=True, variant="candidate", experiment=SimpleNamespace(in_experiment=False)
    )

    class FakeSDK:
        def __init__(self, **_kwargs: object) -> None:
            return None

        def get_experiment_flag(self, _feature: str, identifier: str) -> object:
            return enrolled if identifier == "user_0001" else outside

    monkeypatch.setattr(
        "backend.flagsmith_client.importlib.import_module",
        lambda name: SimpleNamespace(Flagsmith=FakeSDK)
        if name == "flagsmith"
        else SimpleNamespace(DefaultFlag=lambda enabled, value: (enabled, value)),
    )
    sdk_client = FlagsmithClient(replace(_settings(api_key=None), flagsmith_available=True))
    assert sdk_client.experiment_assignment("prompt_variant", "user_0001") == "treatment"
    assert sdk_client.experiment_assignment("prompt_variant", "user_0002") is None
    assert sdk_client.get_experiment_variant("user_0001") == "treatment"


def _stream_events(params: dict[str, object]) -> list[dict[str, object]]:
    response = client.get("/api/experiments/stream", params=params)
    assert response.status_code == 200
    return [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]


def test_stream_sends_exposures_and_conversions_for_persistent_ids(monkeypatch) -> None:
    exposures: list[str] = []
    tracked: list[tuple[str, str]] = []
    flushes: list[bool] = []

    def assign(feature: str, identifier: str) -> str:
        assert feature == "prompt_variant"
        exposures.append(identifier)
        return "candidate" if int(identifier[-4:]) % 2 else "control"

    monkeypatch.setattr(main_module.flagsmith, "mode", "live")
    monkeypatch.setattr(main_module.flagsmith, "experiment_variant_key", assign)
    monkeypatch.setattr(
        main_module.flagsmith,
        "track_event",
        lambda event, identifier: tracked.append((event, identifier)) or True,
    )
    monkeypatch.setattr(main_module.flagsmith, "flush_events", lambda: flushes.append(True) or True)

    events = _stream_events({"scenario": "clear_winner", "sessions": 40})
    final = events[-1]
    assert exposures == [f"user_{index:04d}" for index in range(1, 41)]
    assert {name for name, _ in tracked} <= {"ticket_resolved", "policy_violation"}
    assert all(identifier in exposures for _, identifier in tracked)
    assert final["flagsmith_live"] is True
    assert final["flagsmith_events_queued"] == len(exposures) + len(tracked)
    assert final["flagsmith_events_sent"] == final["flagsmith_events_queued"]
    assert flushes == [True], "events are flushed once, before the final payload"
    assert events[0]["flagsmith_events_sent"] == 0
    # Flagsmith's assignment drives the variant counts.
    assert final["control"]["exposures"] == 20
    assert final["candidate"]["exposures"] == 20
    assert final["flagsmith_variant_keys"] == {"control": 20, "candidate": 20}


@pytest.mark.parametrize(
    ("key", "arm"),
    [
        ("control", "control"),
        ("Control", "control"),
        ("candidate", "treatment"),
        ("treatment", "treatment"),
        ("variant_b", "treatment"),
        (None, None),
    ],
)
def test_any_non_control_variant_key_is_the_candidate_arm(key, arm) -> None:
    from backend.flagsmith_client import normalise_variant

    assert normalise_variant(key) == arm


def test_stream_reports_zero_sent_when_flush_fails(monkeypatch) -> None:
    monkeypatch.setattr(main_module.flagsmith, "mode", "live")
    monkeypatch.setattr(main_module.flagsmith, "experiment_variant_key", lambda *_a: "control")
    monkeypatch.setattr(main_module.flagsmith, "track_event", lambda *_a: True)
    monkeypatch.setattr(main_module.flagsmith, "flush_events", lambda: False)
    final = _stream_events({"scenario": "clear_winner", "sessions": 20})[-1]
    assert final["flagsmith_events_queued"] > 0
    assert final["flagsmith_events_sent"] == 0


def test_stream_offline_sends_nothing() -> None:
    final = _stream_events({"scenario": "clear_winner", "sessions": 20})[-1]
    assert final["flagsmith_live"] is False
    assert final["flagsmith_events_queued"] == final["flagsmith_events_sent"] == 0
