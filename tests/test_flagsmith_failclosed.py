from types import SimpleNamespace

from backend.config import Settings
from backend.flagsmith_client import FLAG_NAMES, FlagsmithClient


def _settings(key: str | None, sdk_available: bool) -> Settings:
    return Settings(
        flagsmith_environment_key=key,
        google_api_key=None,
        groq_api_key=None,
        flagsmith_available=sdk_available,
        flagsmith_cli_available=False,
        pi_available=False,
        cors_origins=(),
    )


def test_missing_sdk_starts_offline_with_every_flag_false() -> None:
    client = FlagsmithClient(_settings("ser.example", sdk_available=False))

    assert client.mode == "fail_closed_offline"
    assert client.snapshot() == {name: False for name in FLAG_NAMES}
    assert client.refresh_now() is False
    assert client.track_event("policy_violation", "offline-user") is False


def test_non_server_side_key_is_rejected() -> None:
    client = FlagsmithClient(_settings("client.example", sdk_available=True))

    assert client.mode == "fail_closed_offline"
    assert client.get_bool("support_agent_enabled") is False
    assert "server-side" in (client.error or "")


def test_unknown_flags_default_to_false() -> None:
    client = FlagsmithClient(_settings(None, sdk_available=False))

    assert client.get_bool("unlisted_feature") is False


def test_server_side_sdk_uses_false_defaults_fast_refresh_and_events(monkeypatch) -> None:
    captured: dict[str, object] = {}

    class FakeFlags:
        def is_feature_enabled(self, name: str) -> bool:
            return name == "support_agent_enabled"

    class FakeSDK:
        def __init__(
            self,
            environment_key: str,
            default_flag_handler: object,
            enable_local_evaluation: bool,
            environment_refresh_interval_seconds: int,
            enable_events: bool,
        ) -> None:
            captured.update(
                {
                    "environment_key": environment_key,
                    "default_flag_handler": default_flag_handler,
                    "enable_local_evaluation": enable_local_evaluation,
                    "environment_refresh_interval_seconds": environment_refresh_interval_seconds,
                    "enable_events": enable_events,
                }
            )
            self.refresh_count = 0

        def get_environment_flags(self) -> FakeFlags:
            return FakeFlags()

        def update_environment(self) -> None:
            self.refresh_count += 1

    def fake_import(name: str) -> object:
        if name == "flagsmith":
            return SimpleNamespace(Flagsmith=FakeSDK)
        if name == "flagsmith.models":
            return SimpleNamespace(DefaultFlag=lambda enabled, value: (enabled, value))
        raise ImportError(name)

    monkeypatch.setattr("backend.flagsmith_client.importlib.import_module", fake_import)
    client = FlagsmithClient(_settings("ser.test", sdk_available=True))

    assert client.mode == "live"
    assert captured["enable_local_evaluation"] is True
    assert captured["environment_refresh_interval_seconds"] == 2
    assert captured["enable_events"] is True
    assert captured["default_flag_handler"]("unknown") == (False, None)
    assert client.snapshot()["support_agent_enabled"] is True
    assert client.refresh_now() is True


def test_missing_environment_key_stays_fail_closed() -> None:
    client = FlagsmithClient(_settings(None, sdk_available=True))

    assert client.mode == "fail_closed_offline"
    assert not any(client.snapshot().values())


def test_experiment_variant_uses_flagsmith_exposure_api(monkeypatch) -> None:
    exposure_identities: list[str] = []

    class FakeFlags:
        def is_feature_enabled(self, name: str) -> bool:
            return name == "prompt_variants_enabled"

    class FakeSDK:
        def __init__(
            self,
            environment_key: str,
            default_flag_handler: object,
            enable_local_evaluation: bool,
            environment_refresh_interval_seconds: int,
            enable_events: bool,
        ) -> None:
            return None

        def get_environment_flags(self) -> FakeFlags:
            return FakeFlags()

        def get_experiment_flag(self, feature_name: str, identifier: str) -> object:
            exposure_identities.append(identifier)
            return SimpleNamespace(variant=SimpleNamespace(key="treatment"))

        def update_environment(self) -> None:
            return None

    def fake_import(name: str) -> object:
        if name == "flagsmith":
            return SimpleNamespace(Flagsmith=FakeSDK)
        if name == "flagsmith.models":
            return SimpleNamespace(DefaultFlag=lambda enabled, value: (enabled, value))
        raise ImportError(name)

    monkeypatch.setattr("backend.flagsmith_client.importlib.import_module", fake_import)
    client = FlagsmithClient(_settings("ser.test", sdk_available=True))

    assert client.snapshot()["prompt_variants_enabled"] is True
    assert client.get_experiment_variant("stable-user-1") == "treatment"
    assert exposure_identities == ["stable-user-1"]


def test_policy_violation_event_uses_flagsmith_event_api(monkeypatch) -> None:
    events: list[tuple[str, str | None]] = []

    class FakeSDK:
        def __init__(
            self,
            environment_key: str,
            default_flag_handler: object,
            enable_local_evaluation: bool,
            environment_refresh_interval_seconds: int,
            enable_events: bool,
        ) -> None:
            return None

        def track_event(self, event: str, identifier: str | None = None) -> None:
            events.append((event, identifier))

    def fake_import(name: str) -> object:
        if name == "flagsmith":
            return SimpleNamespace(Flagsmith=FakeSDK)
        if name == "flagsmith.models":
            return SimpleNamespace(DefaultFlag=lambda enabled, value: (enabled, value))
        raise ImportError(name)

    monkeypatch.setattr("backend.flagsmith_client.importlib.import_module", fake_import)
    client = FlagsmithClient(_settings("ser.test", sdk_available=True))

    assert client.track_event("policy_violation", "stable-user-9") is True
    assert events == [("policy_violation", "stable-user-9")]


def test_mode_recovers_to_live_after_transient_sdk_failure(monkeypatch) -> None:
    attempts = {"count": 0}

    class FakeFlags:
        def is_feature_enabled(self, name: str) -> bool:
            return name == "support_agent_enabled"

    class FlakySDK:
        def __init__(self, **_kwargs: object) -> None:
            return None

        def get_environment_flags(self) -> FakeFlags:
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise RuntimeError("transient network hiccup")
            return FakeFlags()

        def update_environment(self) -> None:
            return None

    def fake_import(name: str) -> object:
        if name == "flagsmith":
            return SimpleNamespace(Flagsmith=FlakySDK)
        if name == "flagsmith.models":
            return SimpleNamespace(DefaultFlag=lambda enabled, value: (enabled, value))
        raise ImportError(name)

    monkeypatch.setattr("backend.flagsmith_client.importlib.import_module", fake_import)
    client = FlagsmithClient(_settings("ser.test", sdk_available=True))

    assert client.mode == "live"
    assert client.error is None
    assert client.snapshot() == {name: False for name in FLAG_NAMES}
    assert client.mode == "fail_closed_offline"
    assert client.error is not None

    recovered = client.snapshot()
    assert recovered["support_agent_enabled"] is True
    assert client.mode == "live"
    assert client.error is None


def test_analytics_option_fallback_and_track_event_failure(monkeypatch) -> None:
    captured: dict[str, object] = {}

    class LegacySDK:
        def __init__(
            self,
            environment_key: str,
            default_flag_handler: object,
            enable_analytics: bool,
        ) -> None:
            captured["enable_analytics"] = enable_analytics

        def track_event(self, _event: str, identifier: str | None = None) -> None:
            raise RuntimeError("analytics unreachable")

    def fake_import(name: str) -> object:
        if name == "flagsmith":
            return SimpleNamespace(Flagsmith=LegacySDK)
        if name == "flagsmith.models":
            return SimpleNamespace(DefaultFlag=lambda enabled, value: (enabled, value))
        raise ImportError(name)

    monkeypatch.setattr("backend.flagsmith_client.importlib.import_module", fake_import)
    client = FlagsmithClient(_settings("ser.test", sdk_available=True))

    assert captured["enable_analytics"] is True
    assert client.track_event("policy_violation", "user-1") is False
    assert client.mode == "fail_closed_offline"
