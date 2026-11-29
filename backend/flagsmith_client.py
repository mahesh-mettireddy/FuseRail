from __future__ import annotations

import importlib
import inspect
import logging
import threading
from collections.abc import Callable
from typing import Literal, Protocol, TypeVar, cast

from backend.config import Settings

logger = logging.getLogger(__name__)
T = TypeVar("T")
FLAG_NAMES = (
    "support_agent_enabled",
    "tool_issue_refund",
    "pii_strict",
    "prompt_variants_enabled",
    "kill_switch",
)
Mode = Literal["live", "fail_closed_offline"]


class EnvironmentFlags(Protocol):
    def is_feature_enabled(self, feature_name: str) -> bool: ...


class FlagsmithSDK(Protocol):
    def get_environment_flags(self) -> EnvironmentFlags: ...

    def get_experiment_flag(self, feature_name: str, identifier: str) -> object: ...

    def track_event(self, event: str, identifier: str | None = None) -> None: ...

    def update_environment(self) -> None: ...

    def flush_events(self) -> None: ...


_CONTROL_KEY = "control"


def _variant_key(flag: object) -> str | None:
    """SDK 6.7+ exposes the variant as its key string; older shapes wrap it in an object."""
    variant = getattr(flag, "variant", None)
    if isinstance(variant, str):
        return variant
    key = getattr(variant, "key", None)
    return key if isinstance(key, str) else None


def normalise_variant(key: str | None) -> str | None:
    """Two-arm mapping: Flagsmith reserves "control" for the flag's own value, so any
    other variant key is the candidate arm."""
    if key is None:
        return None
    return "control" if key.strip().lower() == _CONTROL_KEY else "treatment"


_normalise_variant = normalise_variant


def _false_default(_feature_name: str) -> object:
    try:
        default_flag = importlib.import_module("flagsmith.models").DefaultFlag
    except (ImportError, AttributeError):
        return False
    return default_flag(False, None)


class FlagsmithClient:
    def __init__(self, settings: Settings) -> None:
        self._lock = threading.RLock()
        self.mode: Mode = "fail_closed_offline"
        self._client: FlagsmithSDK | None = None
        self._error: str | None = None
        key = settings.flagsmith_environment_key
        if not settings.flagsmith_available:
            self._error = "Flagsmith SDK is not installed"
            return
        if not key:
            self._error = "FLAGSMITH_ENVIRONMENT_KEY is not configured"
            return
        if not key.startswith("ser."):
            self._error = "A Flagsmith server-side Environment Key is required"
            logger.warning("Flagsmith disabled: %s", self._error)
            return
        try:
            sdk = importlib.import_module("flagsmith")
            client_type = getattr(sdk, "Flagsmith")
            parameters = inspect.signature(client_type).parameters
            options: dict[str, object] = {
                "environment_key": key,
                "default_flag_handler": _false_default,
            }
            supported_options: dict[str, object] = {
                "enable_local_evaluation": True,
                "environment_refresh_interval_seconds": 2,
            }
            if "enable_events" in parameters:
                supported_options["enable_events"] = True
            elif "enable_analytics" in parameters:
                supported_options["enable_analytics"] = True
            options.update(
                (name, value) for name, value in supported_options.items() if name in parameters
            )
            client_factory = cast(Callable[..., object], client_type)
            self._client = cast(FlagsmithSDK, client_factory(**options))
            self.mode = "live"
        except (ImportError, AttributeError, TypeError, ValueError, OSError) as exc:
            self._error = f"Flagsmith initialization failed: {type(exc).__name__}"
            logger.warning("%s", self._error)

    @property
    def error(self) -> str | None:
        with self._lock:
            return self._error

    def _get_client(self) -> FlagsmithSDK | None:
        with self._lock:
            return self._client

    def _record_success(self) -> None:
        with self._lock:
            self.mode = "live"
            self._error = None

    def _record_failure(self, message: str, *, log_error: bool = False) -> None:
        with self._lock:
            self._error = message
            self.mode = "fail_closed_offline"
        if log_error:
            logger.error("%s", message)
        else:
            logger.warning("%s", message)

    def _call_sdk(
        self,
        operation: Callable[[FlagsmithSDK], T],
        error_prefix: str,
        fallback: T,
    ) -> T:
        client = self._get_client()
        if client is None:
            return fallback
        try:
            result = operation(client)
        except (AttributeError, OSError, RuntimeError, TypeError, ValueError) as exc:
            self._record_failure(f"{error_prefix}: {type(exc).__name__}")
            return fallback
        self._record_success()
        return result

    def get_bool(self, name: str) -> bool:
        if name not in FLAG_NAMES:
            return False
        return self._call_sdk(
            lambda client: bool(client.get_environment_flags().is_feature_enabled(name)),
            "Flagsmith evaluation failed",
            False,
        )

    def refresh_now(self) -> bool:
        client = self._get_client()
        if client is None:
            return False
        update = getattr(client, "update_environment", None)
        if not callable(update):
            self._record_failure("Flagsmith SDK does not expose update_environment", log_error=True)
            return False

        def _refresh(_sdk: FlagsmithSDK) -> bool:
            update()
            return True

        return self._call_sdk(_refresh, "Flagsmith environment refresh failed", False)

    def get_experiment_variant(self, identifier: str) -> str | None:
        """Prompt variant for a persistent identity: "treatment", "control", or None."""

        def _variant(client: FlagsmithSDK) -> str | None:
            flag = client.get_experiment_flag("prompt_variant", identifier)
            return _normalise_variant(_variant_key(flag))

        return self._call_sdk(_variant, "Flagsmith experiment evaluation failed", None)

    def experiment_variant_key(self, feature_name: str, identifier: str) -> str | None:
        """Evaluate an experiment flag and return Flagsmith's raw variant key, only when the
        SDK recorded an exposure (flag on, identity enrolled, variant assigned)."""

        def _assign(client: FlagsmithSDK) -> str | None:
            flag = client.get_experiment_flag(feature_name, identifier)
            experiment = getattr(flag, "experiment", None)
            enrolled = getattr(experiment, "in_experiment", False)
            if not getattr(flag, "enabled", False) or not enrolled:
                return None
            return _variant_key(flag)

        return self._call_sdk(_assign, "Flagsmith experiment evaluation failed", None)

    def experiment_assignment(self, feature_name: str, identifier: str) -> str | None:
        """Normalised arm ("control" / "treatment") for an enrolled identity, else None."""
        return normalise_variant(self.experiment_variant_key(feature_name, identifier))

    def flush_events(self) -> bool:
        client = self._get_client()
        flush = getattr(client, "flush_events", None) if client is not None else None
        if not callable(flush):
            return False

        def _flush(_sdk: FlagsmithSDK) -> bool:
            flush()
            return True

        return self._call_sdk(_flush, "Flagsmith event flush failed", False)

    def track_event(self, event: str, identifier: str) -> bool:
        client = self._get_client()
        if client is None:
            return False
        track = getattr(client, "track_event", None)
        if not callable(track):
            self._record_failure("Flagsmith SDK does not expose track_event", log_error=True)
            return False

        def _track(_sdk: FlagsmithSDK) -> bool:
            track(event, identifier=identifier)
            return True

        return self._call_sdk(_track, "Flagsmith event tracking failed", False)

    def snapshot(self) -> dict[str, bool]:
        fallback = {name: False for name in FLAG_NAMES}

        def _read_flags(client: FlagsmithSDK) -> dict[str, bool]:
            flags = client.get_environment_flags()
            return {name: bool(flags.is_feature_enabled(name)) for name in FLAG_NAMES}

        return self._call_sdk(_read_flags, "Flagsmith evaluation failed", fallback)
