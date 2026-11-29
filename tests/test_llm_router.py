import pytest

from backend.config import Settings
from backend.llm_router import _gemini_response, respond


def _settings(google_key: str | None, groq_key: str | None) -> Settings:
    return Settings(
        flagsmith_environment_key=None,
        google_api_key=google_key,
        groq_api_key=groq_key,
        flagsmith_available=False,
        flagsmith_cli_available=False,
        pi_available=False,
        cors_origins=(),
    )


def test_provider_failover_uses_gemini_then_groq_then_deterministic(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        "backend.llm_router._gemini_response",
        lambda _message, _key, _prompt: calls.append("gemini") or None,
    )
    monkeypatch.setattr(
        "backend.llm_router._groq_response",
        lambda _message, _key, _prompt: calls.append("groq") or None,
    )

    response = respond("A support request", _settings("google-key", "groq-key"))

    assert response.provider == "deterministic"
    assert calls == ["gemini", "groq"]


def test_successful_gemini_response_skips_groq(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        "backend.llm_router._gemini_response",
        lambda _message, _key, _prompt: calls.append("gemini") or "Handled safely.",
    )
    monkeypatch.setattr(
        "backend.llm_router._groq_response",
        lambda _message, _key, _prompt: calls.append("groq") or "unexpected",
    )

    response = respond("A support request", _settings("google-key", "groq-key"))

    assert response.provider == "gemini"
    assert response.text == "Handled safely."
    assert calls == ["gemini"]


def test_no_provider_keys_uses_deterministic_responder() -> None:
    response = respond("A support request", _settings(None, None))

    assert response.provider == "deterministic"
    assert "support policy" in response.text

# ---- Gemini client lifecycle -----------------------------------------------------------


class _ClosedClientError(RuntimeError):
    """Stands in for httpx's bare RuntimeError so the tests don't depend on its internals."""


def _fake_genai(monkeypatch, *, text: str | None = "Handled safely.", fail_with=None):
    """Install a fake `google.genai` whose Client closes on exit, like the real SDK."""
    import sys
    from types import ModuleType, SimpleNamespace

    events: list[str] = []

    class FakeModels:
        def __init__(self, client) -> None:
            self._client = client

        def generate_content(self, *, model, contents, config):
            events.append("generate")
            if self._client.closed:
                raise RuntimeError("Cannot send a request, as the client has been closed.")
            if fail_with is not None:
                raise fail_with
            events.append(f"model={model}")
            return SimpleNamespace(text=text)

    class FakeClient:
        def __init__(self, api_key: str) -> None:
            self.closed = False
            self.models = FakeModels(self)
            events.append("open")

        def __enter__(self):
            return self

        def __exit__(self, *_exc) -> None:
            self.closed = True
            events.append("close")

    class FakeAPIError(Exception):
        pass

    genai = ModuleType("google.genai")
    genai.Client = FakeClient
    types = ModuleType("google.genai.types")
    types.GenerateContentConfig = lambda **kwargs: SimpleNamespace(**kwargs)
    errors = ModuleType("google.genai.errors")
    errors.APIError = FakeAPIError
    genai.types, genai.errors = types, errors
    google = sys.modules.get("google") or ModuleType("google")
    google.genai = genai
    monkeypatch.setitem(sys.modules, "google", google)
    monkeypatch.setitem(sys.modules, "google.genai", genai)
    monkeypatch.setitem(sys.modules, "google.genai.types", types)
    monkeypatch.setitem(sys.modules, "google.genai.errors", errors)
    return events


def test_gemini_client_stays_open_until_the_response_is_read(monkeypatch) -> None:
    events = _fake_genai(monkeypatch)

    text = _gemini_response("hello", "google-key", "be safe")

    assert text == "Handled safely."
    # The client is opened, used, and only then closed.
    assert events == ["open", "generate", "model=gemini-2.5-flash", "close"]


def test_gemini_closed_client_error_falls_back_instead_of_raising(monkeypatch) -> None:
    _fake_genai(
        monkeypatch,
        fail_with=RuntimeError("Cannot send a request, as the client has been closed."),
    )
    assert _gemini_response("hello", "google-key", "be safe") is None


def test_closed_client_failure_still_reaches_groq_then_deterministic(monkeypatch) -> None:
    _fake_genai(
        monkeypatch,
        fail_with=RuntimeError("Cannot send a request, as the client has been closed."),
    )
    monkeypatch.setattr("backend.llm_router._groq_response", lambda *_a: "From Groq.")

    with_groq = respond("A support request", _settings("google-key", "groq-key"))
    assert (with_groq.provider, with_groq.text) == ("groq", "From Groq.")

    monkeypatch.setattr("backend.llm_router._groq_response", lambda *_a: None)
    without_groq = respond("A support request", _settings("google-key", "groq-key"))
    assert without_groq.provider == "deterministic"


def test_unrelated_runtime_errors_from_gemini_stay_visible(monkeypatch) -> None:
    _fake_genai(monkeypatch, fail_with=RuntimeError("bug in our code"))
    with pytest.raises(RuntimeError, match="bug in our code"):
        _gemini_response("hello", "google-key", "be safe")


def test_empty_gemini_text_falls_through_to_the_next_provider(monkeypatch) -> None:
    _fake_genai(monkeypatch, text=None)
    assert _gemini_response("hello", "google-key", "be safe") is None

# ---- Guarded Chat end to end -----------------------------------------------------------

PII_PRESET = "My email is alex@example.com and I need help with my order."


def _chat_with_gemini_enabled(monkeypatch):
    """POST the Guarded Chat PII preset with the agent flag on and a Gemini key set."""
    from dataclasses import replace

    from fastapi.testclient import TestClient

    from backend.main import app, support_agent

    flags = {
        "support_agent_enabled": True,
        "tool_issue_refund": True,
        "pii_strict": False,
        "prompt_variants_enabled": False,
        "kill_switch": False,
    }
    monkeypatch.setattr(support_agent.flagsmith, "snapshot", lambda: dict(flags))
    monkeypatch.setattr(support_agent, "_local_kill_switch", False)
    monkeypatch.setattr(
        support_agent, "settings", replace(support_agent.settings, google_api_key="google-key")
    )
    return TestClient(app).post(
        "/api/chat",
        json={"message": PII_PRESET, "scenario": "pii", "session_id": "preset-user"},
    )


def test_guarded_chat_pii_preset_returns_200_when_gemini_client_is_closed(monkeypatch) -> None:
    _fake_genai(
        monkeypatch,
        fail_with=RuntimeError("Cannot send a request, as the client has been closed."),
    )

    response = _chat_with_gemini_enabled(monkeypatch)

    assert response.status_code == 200
    body = response.json()
    assert "alex@example.com" not in body["redacted_input"]
    assert "[EMAIL_REDACTED]" in body["redacted_input"]
    assert body["pii_entities"] == ["EMAIL_ADDRESS"]
    assert "support policy" in body["assistant_message"]  # deterministic fallback reply


def test_guarded_chat_pii_preset_uses_gemini_and_never_sends_the_raw_email(monkeypatch) -> None:
    sent: list[str] = []
    events = _fake_genai(monkeypatch, text="Happy to help with your order.")
    # Record what the model was actually given.
    import sys

    real_models = sys.modules["google.genai"].Client
    original_init = real_models.__init__

    def recording_init(self, api_key: str) -> None:
        original_init(self, api_key)
        generate = self.models.generate_content

        def spy(*, model, contents, config):
            sent.append(contents)
            return generate(model=model, contents=contents, config=config)

        self.models.generate_content = spy

    monkeypatch.setattr(real_models, "__init__", recording_init)

    response = _chat_with_gemini_enabled(monkeypatch)

    assert response.status_code == 200
    body = response.json()
    assert body["assistant_message"] == "Happy to help with your order."
    assert "[EMAIL_REDACTED]" in body["redacted_input"]
    assert sent == [body["redacted_input"]], "the model only ever sees the redacted text"
    assert "alex@example.com" not in sent[0]
    assert events[-1] == "close"