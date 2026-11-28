from __future__ import annotations

import logging
import re
import threading
from dataclasses import dataclass

logger = logging.getLogger(__name__)

_EMAIL = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
_CARD_CANDIDATE = re.compile(r"(?<![A-Za-z0-9_.])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9_])")
_SSN = re.compile(r"\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b")
_API_KEY = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{16,}|ser\.[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|"
    r"gsk_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})\b"
)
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


def _redact_api_keys(text: str) -> tuple[str, list[str]]:
    entities: list[str] = []

    def replace_api_key(_match: re.Match[str]) -> str:
        entities.append("API_KEY")
        return "[API_KEY_REDACTED]"

    return _API_KEY.sub(replace_api_key, text), entities


def _regex_redact(text: str, *, include_api_keys: bool = True) -> tuple[str, list[str]]:
    entities: list[str] = []
    redacted = text
    if include_api_keys:
        redacted, key_entities = _redact_api_keys(redacted)
        entities.extend(key_entities)

    def replace_email(_match: re.Match[str]) -> str:
        entities.append("EMAIL_ADDRESS")
        return "[EMAIL_REDACTED]"

    redacted = _EMAIL.sub(replace_email, redacted)

    def replace_ssn(_match: re.Match[str]) -> str:
        entities.append("US_SSN")
        return "[SSN_REDACTED]"

    redacted = _SSN.sub(replace_ssn, redacted)

    def replace_card(match: re.Match[str]) -> str:
        if _luhn_valid(match.group()):
            entities.append("CREDIT_CARD")
            return "[CARD_REDACTED]"
        return match.group()

    redacted = _CARD_CANDIDATE.sub(replace_card, redacted)

    def replace_phone(match: re.Match[str]) -> str:
        candidate = match.group()
        if sum(char.isdigit() for char in candidate) >= 10:
            entities.append("PHONE_NUMBER")
            return "[PHONE_REDACTED]"
        return candidate

    return _PHONE.sub(replace_phone, redacted), entities


_presidio_lock = threading.RLock()
_presidio_engine_cache: tuple[object, object] | None = None
_chaos_presidio_cache: tuple[object, object, object] | None = None


def _presidio_engines() -> tuple[object, object] | None:
    global _presidio_engine_cache  # noqa: PLW0603
    with _presidio_lock:
        if _presidio_engine_cache is not None:
            return _presidio_engine_cache
        try:
            from presidio_analyzer import AnalyzerEngine, Pattern, PatternRecognizer
            from presidio_anonymizer import AnonymizerEngine

            analyzer = AnalyzerEngine()
            analyzer.registry.add_recognizer(
                PatternRecognizer(
                    supported_entity="API_KEY",
                    patterns=[Pattern("api_key_token", _API_KEY.pattern, 0.9)],
                )
            )
            _presidio_engine_cache = (analyzer, AnonymizerEngine())
            return _presidio_engine_cache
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


def has_prompt_injection(text: str, scenario: str | None = None) -> bool:
    return scenario == "prompt_injection" or any(
        pattern.search(text) is not None for pattern in _INJECTION_PATTERNS
    )


def extract_unprotected_pii(text: str) -> list[str]:
    """Collect raw PII tokens in order without overlapping duplicate spans."""
    candidates: list[tuple[int, int, str]] = []
    for pattern in (_API_KEY, _EMAIL, _SSN, _CARD_CANDIDATE, _PHONE):
        for match in pattern.finditer(text):
            if pattern is _PHONE and sum(char.isdigit() for char in match.group()) < 10:
                continue
            candidates.append((match.start(), match.end(), match.group()))
    leaked: list[str] = []
    occupied: list[tuple[int, int]] = []
    for start, end, value in candidates:
        if any(not (end <= o_start or start >= o_end) for o_start, o_end in occupied):
            continue
        occupied.append((start, end))
        leaked.append(value)
    return leaked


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
    prompt_injection = has_prompt_injection(text, scenario)
    return GuardrailResult(
        original_text=text,
        redacted_text=redacted_text,
        pii_entities=tuple(dict.fromkeys(entities)),
        prompt_injection=prompt_injection,
        blocked=prompt_injection,
    )


def redact_chaos_input(text: str) -> tuple[str, tuple[str, ...]]:
    global _chaos_presidio_cache  # noqa: PLW0603
    prepared_text, key_entities = _redact_api_keys(text)
    try:
        with _presidio_lock:
            if _chaos_presidio_cache is None:
                from presidio_analyzer import Pattern, PatternRecognizer
                from presidio_anonymizer import AnonymizerEngine
                from presidio_anonymizer.entities import OperatorConfig

                recognizer = PatternRecognizer(
                    supported_entity="CREDIT_CARD",
                    patterns=[Pattern("card_candidate", _CARD_CANDIDATE.pattern, 0.9)],
                )
                operators = {
                    "CREDIT_CARD": OperatorConfig("replace", {"new_value": "<CREDIT_CARD>"})
                }
                _chaos_presidio_cache = (recognizer, AnonymizerEngine(), operators)

        recognizer, anonymizer, operators = _chaos_presidio_cache
        matches = recognizer.analyze(text=prepared_text, entities=["CREDIT_CARD"])
        redacted = (
            anonymizer.anonymize(
                text=prepared_text,
                analyzer_results=matches,
                operators=operators,
            ).text
            if matches
            else prepared_text
        )
        card_entities = ["CREDIT_CARD"] if matches else []
    except (AttributeError, ImportError, OSError, RuntimeError, TypeError, ValueError) as exc:
        logger.warning("Presidio card redaction unavailable: %s", type(exc).__name__)
        card_entities = []

        def replace_card(_match: re.Match[str]) -> str:
            card_entities.append("CREDIT_CARD")
            return "<CREDIT_CARD>"

        redacted = _CARD_CANDIDATE.sub(replace_card, prepared_text)

    redacted, entities = _regex_redact(redacted, include_api_keys=False)
    return redacted, tuple(dict.fromkeys([*key_entities, *card_entities, *entities]))
