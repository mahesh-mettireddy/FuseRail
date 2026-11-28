from __future__ import annotations

import importlib
import inspect
import logging
import threading
from collections.abc import Callable
from typing import Literal, Protocol, cast

from backend.config import Settings

logger = logging.getLogger(__name__)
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
        return self._error

    def get_bool(self, name: str) -> bool:
        with self._lock:
            if self._client is None or name not in FLAG_NAMES:
                return False
            try:
                flags = self._client.get_environment_flags()
                result = bool(flags.is_feature_enabled(name))
                self.mode = "live"
                return result
            except (AttributeError, OSError, RuntimeError, TypeError, ValueError) as exc:
                self._error = f"Flagsmith evaluation failed: {type(exc).__name__}"
                self.mode = "fail_closed_offline"
                logger.warning("%s", self._error)
                return False

    def refresh_now(self) -> bool:
        with self._lock:
            if self._client is None:
                return False
            update = getattr(self._client, "update_environment", None)
            if not callable(update):
                self._error = "Flagsmith SDK does not expose update_environment"
                logger.error("%s", self._error)
                return False
            try:
                update()
            except (OSError, RuntimeError, TypeError, ValueError) as exc:
                self._error = f"Flagsmith environment refresh failed: {type(exc).__name__}"
                self.mode = "fail_closed_offline"
                logger.warning("%s", self._error)
                return False
            self.mode = "live"
            return True

    def get_experiment_variant(self, identifier: str) -> str | None:
        with self._lock:
            if self._client is None:
                return None
            try:
                flag = self._client.get_experiment_flag("prompt_variant", identifier)
                variant = getattr(flag, "variant", None)
                key = getattr(variant, "key", None)
                self.mode = "live"
                return key if isinstance(key, str) else None
            except (
                AttributeError,
                OSError,
                RuntimeError,
                TypeError,
                ValueError,
            ) as exc:
                self._error = f"Flagsmith experiment evaluation failed: {type(exc).__name__}"
                self.mode = "fail_closed_offline"
                logger.warning("%s", self._error)
                return None

    def track_event(self, event: str, identifier: str) -> bool:
        with self._lock:
            if self._client is None:
                return False
            track = getattr(self._client, "track_event", None)
            if not callable(track):
                self._error = "Flagsmith SDK does not expose track_event"
                logger.error("%s", self._error)
                return False
            try:
                track(event, identifier=identifier)
            except (AttributeError, OSError, RuntimeError, TypeError, ValueError) as exc:
                self._error = f"Flagsmith event tracking failed: {type(exc).__name__}"
                self.mode = "fail_closed_offline"
                logger.warning("%s", self._error)
                return False
            self.mode = "live"
            return True

    def snapshot(self) -> dict[str, bool]:
        with self._lock:
            if self._client is None:
                return {name: False for name in FLAG_NAMES}
            try:
                flags = self._client.get_environment_flags()
                result = {name: bool(flags.is_feature_enabled(name)) for name in FLAG_NAMES}
                self.mode = "live"
                return result
            except (AttributeError, OSError, RuntimeError, TypeError, ValueError) as exc:
                self._error = f"Flagsmith evaluation failed: {type(exc).__name__}"
                self.mode = "fail_closed_offline"
                logger.warning("%s", self._error)
                return {name: False for name in FLAG_NAMES}
