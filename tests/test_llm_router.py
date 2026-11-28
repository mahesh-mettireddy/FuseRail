from backend.config import Settings
from backend.llm_router import respond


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
