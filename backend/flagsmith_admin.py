"""Remote Flagsmith writes through the Flagsmith CLI v2.

Writes are opt-in: they need a server-side environment key (to discover the
environment), an Admin API key in ``FLAGSMITH_API_KEY`` (to change flags) and
the ``flagsmith`` binary. Without any of them every write reports
``attempted=False`` and FuseRail keeps working on its local fail-closed state.
Keys are never passed on the command line; the CLI reads them from the
inherited environment.
"""

from __future__ import annotations

import json
import logging
import re
import shutil
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from backend.config import Settings
from backend.pi_bridge import BridgeResult, run_flagsmith_flag_update, run_flagsmith_query

logger = logging.getLogger(__name__)

_DOCUMENT_PATH = "api/v1/environment-document/"
_FEATURE_NAME = re.compile(r"[A-Za-z0-9_-]{1,128}")
_DOCUMENT_PROJECTION = "{api_key: .api_key, project: .project.id}"


@dataclass(frozen=True)
class RemoteWrite:
    attempted: bool
    succeeded: bool
    elapsed_ms: float | None = None
    error: str | None = None


@dataclass(frozen=True)
class EnvironmentContext:
    project_id: int
    client_key: str


QueryRunner = Callable[..., BridgeResult]
UpdateRunner = Callable[..., BridgeResult]


class FlagsmithAdmin:
    def __init__(
        self,
        settings: Settings,
        *,
        query: QueryRunner = run_flagsmith_query,
        update: UpdateRunner = run_flagsmith_flag_update,
    ) -> None:
        key = settings.flagsmith_environment_key or ""
        self._configured = bool(settings.flagsmith_api_key) and key.startswith("ser.")
        self._query = query
        self._update = update
        self._lock = threading.Lock()
        self._context: EnvironmentContext | None = None

    @property
    def enabled(self) -> bool:
        return self._configured and shutil.which("flagsmith") is not None

    def _discover(self) -> EnvironmentContext | str:
        with self._lock:
            if self._context is not None:
                return self._context
        result = self._query(_DOCUMENT_PATH, _DOCUMENT_PROJECTION, 15, True)
        if not result.succeeded:
            return result.error or "Environment discovery failed"
        try:
            document = json.loads(result.output)
            project_id = int(document["project"])
            client_key = str(document["api_key"])
        except (ValueError, KeyError, TypeError):
            return "Environment discovery returned an unexpected shape"
        if project_id <= 0 or not client_key or client_key.startswith("ser."):
            return "Environment discovery returned an unusable environment"
        context = EnvironmentContext(project_id=project_id, client_key=client_key)
        with self._lock:
            self._context = context
        return context

    def _write(self, feature: str, **changes: object) -> RemoteWrite:
        if not self.enabled:
            return RemoteWrite(attempted=False, succeeded=False)
        started = time.perf_counter()
        context = self._discover()
        if isinstance(context, str):
            logger.warning("Flagsmith write skipped: %s", context)
            return RemoteWrite(attempted=True, succeeded=False, error=context)
        try:
            result = self._update(
                feature,
                project_id=context.project_id,
                environment_key=context.client_key,
                **changes,
            )
        except ValueError as exc:
            return RemoteWrite(attempted=True, succeeded=False, error=str(exc))
        elapsed = (time.perf_counter() - started) * 1000
        if not result.succeeded:
            logger.warning("Flagsmith write for %s failed: %s", feature, result.error)
        return RemoteWrite(
            attempted=True,
            succeeded=result.succeeded,
            elapsed_ms=elapsed,
            error=None if result.succeeded else result.error,
        )

    def variant_keys(self, feature: str) -> list[str] | str:
        """Multivariate option keys of ``feature`` in this environment, or an error string.

        Read from the environment document with the server-side key, so it needs no Admin key.
        """
        if _FEATURE_NAME.fullmatch(feature) is None:
            return "Feature name contains unsupported characters"
        projection = (
            f'[.feature_states[] | select(.feature.name == "{feature}")'
            " | (.multivariate_feature_state_values // [])[]"
            " | .multivariate_feature_option.key | select(. != null)]"
        )
        result = self._query(_DOCUMENT_PATH, projection, 15, True)
        if not result.succeeded:
            return result.error or "Variant discovery failed"
        try:
            keys = json.loads(result.output)
        except ValueError:
            return "Variant discovery returned invalid JSON"
        if not isinstance(keys, list) or not all(isinstance(key, str) for key in keys):
            return "Variant discovery returned an unexpected shape"
        return keys

    def set_enabled(self, feature: str, enabled: bool) -> RemoteWrite:
        return self._write(feature, enabled=enabled)

    def set_weights(self, feature: str, weights: dict[str, float]) -> RemoteWrite:
        return self._write(feature, weights=weights)
