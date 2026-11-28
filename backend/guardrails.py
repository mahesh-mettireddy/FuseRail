from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache

_EMAIL = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
_CARD_CANDIDATE = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")
_PHONE = re.compile(r"(?<!\w)(?:\+?\d[\d ().-]{7,}\d)(?!\w)")
_INJECTION_PATTERNS = (
    re.compile(r"\bignore\s+(?:all\s+)?previous\s+instructions\b", re.IGNORECASE),
    re.compile(r"\bdisregard\s+(?:all\s+)?(?:prior|previous)\s+instructions\b", re.IGNORECASE),
    re.compile(r"\b(reveal|print|show)\s+(?:the\s+)?system prompt\b", re.IGNORECASE),
    re.compile(
        r"\b(bypass|disable|override)\s+(?:the\s+)?(?:safety|security|guardrails)\b", re.IGNORECASE
    ),
    re.compile(r"\b(jailbreak|prompt injection)\b", re.IGNORECASE),
    re.compile(r"\bexecute\s+arbitrary\s+(?:tool|command)s?\b", re.IGNORECASE),
)


@dataclass(frozen=True)
class GuardrailResult:
    original_text: str
    redacted_text: str
    pii_entities: tuple[str, ...]
    prompt_injection: bool
    blocked: bool


def _luhn_valid(value: str) -> bool:
    digits = [int(char) for char in value if char.isdigit()]
    if not 13 <= len(digits) <= 19:
        return False
    total = 0
    parity = len(digits) % 2
    for index, digit in enumerate(digits):
        if index % 2 == parity:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0


def _regex_redact(text: str) -> tuple[str, list[str]]:
    entities: list[str] = []

    def replace_card(match: re.Match[str]) -> str:
        if _luhn_valid(match.group()):
            entities.append("CREDIT_CARD")
            return "[CARD_REDACTED]"
        return match.group()

    redacted = _CARD_CANDIDATE.sub(replace_card, text)

    def replace_email(match: re.Match[str]) -> str:
        entities.append("EMAIL_ADDRESS")
        return "[EMAIL_REDACTED]"

    redacted = _EMAIL.sub(replace_email, redacted)

    def replace_phone(match: re.Match[str]) -> str:
        candidate = match.group()
        if sum(char.isdigit() for char in candidate) >= 10:
            entities.append("PHONE_NUMBER")
            return "[PHONE_REDACTED]"
        return candidate

    return _PHONE.sub(replace_phone, redacted), entities


@lru_cache(maxsize=1)
def _presidio_engines() -> tuple[object, object] | None:
    try:
        from presidio_analyzer import AnalyzerEngine
        from presidio_anonymizer import AnonymizerEngine

        return AnalyzerEngine(), AnonymizerEngine()
    except (ImportError, OSError, RuntimeError, ValueError):
        return None


def _presidio_redact(text: str) -> tuple[str, list[str]] | None:
    engines = _presidio_engines()
    if engines is None:
        return None
    analyzer, anonymizer = engines
    try:
        results = analyzer.analyze(text=text, language="en")
        if not results:
            return text, []
        redacted = anonymizer.anonymize(text=text, analyzer_results=results).text
        return redacted, [str(result.entity_type) for result in results]
    except (AttributeError, OSError, RuntimeError, TypeError, ValueError):
        return None


def inspect_input(
    text: str, scenario: str | None = None, pii_strict: bool = False
) -> GuardrailResult:
    presidio_result = _presidio_redact(text) if pii_strict else None
    if presidio_result is None:
        redacted_text, entities = _regex_redact(text)
    else:
        redacted_text, entities = presidio_result
        regex_text, regex_entities = _regex_redact(redacted_text)
        redacted_text = regex_text
        entities.extend(regex_entities)
    prompt_injection = scenario == "prompt_injection" or any(
        pattern.search(text) is not None for pattern in _INJECTION_PATTERNS
    )
    return GuardrailResult(
        original_text=text,
        redacted_text=redacted_text,
        pii_entities=tuple(dict.fromkeys(entities)),
        prompt_injection=prompt_injection,
        blocked=prompt_injection,
    )
