from __future__ import annotations

import logging
from dataclasses import dataclass

from backend.config import Settings

logger = logging.getLogger(__name__)

_PROMPT_VARIANTS = {
    "control": (
        "You are a support assistant. Follow the established safety policy, "
        "do not claim actions that were not performed, and ask for clarification when needed."
    ),
    "treatment": (
        "You are a concise support assistant. Offer clear next steps, follow the established "
        "safety policy, and never claim actions that were not performed."
    ),
}


@dataclass(frozen=True)
class LLMResponse:
    text: str
    provider: str


def deterministic_response(message: str) -> str:
    normalized = " ".join(message.split())
    if not normalized:
        return "Please describe the support issue you would like help with."
    return (
        "I can help with that. I have captured your request and will follow the "
        "available support policy. If this needs an account change, a human agent "
        "can review it."
    )


def _gemini_response(message: str, api_key: str, system_instruction: str) -> str | None:
    try:
        from google import genai
        from google.genai import types
        from google.genai.errors import APIError
    except ImportError:
        logger.info("Google GenAI SDK unavailable; continuing to the next provider")
        return None
    try:
        # Keep the Client referenced for the whole call. A chained temporary
        # (`genai.Client(...).models.generate_content(...)`) leaves nothing holding the
        # Client, and its __del__ closes the shared HTTP client mid-request.
        with genai.Client(api_key=api_key) as client:
            response = client.models.generate_content(
                model="gemini-2.5-flash",
                contents=message,
                config=types.GenerateContentConfig(system_instruction=system_instruction),
            )
            text = response.text
        return text or None
    except (APIError, OSError, TimeoutError, ValueError) as exc:
        logger.warning("Gemini request failed: %s", type(exc).__name__)
        return None
    except RuntimeError as exc:
        # httpx raises a bare RuntimeError for a closed client. Fall back for that one
        # failure only; any other RuntimeError is a real bug and must stay visible.
        if not _is_closed_client_error(exc):
            raise
        logger.warning("Gemini request failed: client closed before the request completed")
        return None


def _is_closed_client_error(exc: RuntimeError) -> bool:
    return "client has been closed" in str(exc).lower()


def _groq_response(message: str, api_key: str, system_instruction: str) -> str | None:
    try:
        from groq import APIError, Groq
    except ImportError:
        logger.info("Groq SDK unavailable; using deterministic responder")
        return None
    try:
        response = Groq(api_key=api_key).chat.completions.create(
            model="llama-3.3-70b-versatile",
            messages=[
                {"role": "system", "content": system_instruction},
                {"role": "user", "content": message},
            ],
        )
        content = response.choices[0].message.content
        return content if isinstance(content, str) and content else None
    except (APIError, OSError, TimeoutError, ValueError) as exc:
        logger.warning("Groq request failed: %s", type(exc).__name__)
        return None


def respond(message: str, settings: Settings, prompt_variant: str = "control") -> LLMResponse:
    system_instruction = _PROMPT_VARIANTS.get(prompt_variant, _PROMPT_VARIANTS["control"])
    if settings.google_api_key:
        text = _gemini_response(message, settings.google_api_key, system_instruction)
        if text:
            return LLMResponse(text=text, provider="gemini")
    if settings.groq_api_key:
        text = _groq_response(message, settings.groq_api_key, system_instruction)
        if text:
            return LLMResponse(text=text, provider="groq")
    return LLMResponse(text=deterministic_response(message), provider="deterministic")
