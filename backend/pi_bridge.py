from __future__ import annotations

import re
import shlex
import shutil
import subprocess
import tempfile
from dataclasses import dataclass


@dataclass(frozen=True)
class BridgeResult:
    available: bool
    succeeded: bool
    output: str
    error: str | None = None


def _run(command: list[str], timeout_seconds: int) -> BridgeResult:
    try:
        # A neutral working directory keeps the CLI from discovering a stray flagsmith.json;
        # credentials come from the inherited environment variables only.
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
            check=False,
            cwd=tempfile.gettempdir(),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return BridgeResult(
            available=True,
            succeeded=False,
            output="",
            error=f"Command failed: {type(exc).__name__}",
        )
    if result.returncode == 0:
        return BridgeResult(available=True, succeeded=True, output=result.stdout)
    return BridgeResult(
        available=True,
        succeeded=False,
        output=result.stdout,
        error=_describe_failure(result.returncode, result.stderr),
    )


_SECRET_TOKEN = re.compile(
    r"(?:sk-|ser\.|ghp_|gsk_|AIza|Bearer\s+|Api-Key\s+)[A-Za-z0-9._-]{6,}", re.IGNORECASE
)


def _describe_failure(returncode: int, stderr: str | None) -> str:
    """Return a short, secret-free reason for a failed command."""
    first_line = next((line.strip() for line in (stderr or "").splitlines() if line.strip()), "")
    reason = _SECRET_TOKEN.sub("[REDACTED]", first_line)[:160]
    if reason:
        return f"Command exited with status {returncode}: {reason}"
    return f"Command exited with status {returncode}"


def run_pi_prompt(prompt: str, timeout_seconds: int = 60) -> BridgeResult:
    executable = shutil.which("pi")
    if executable is None:
        return BridgeResult(False, False, "", "Pi CLI is unavailable; offline mode.")
    if not prompt.strip():
        raise ValueError("Pi prompt must not be empty")
    return _run([executable, "-p", prompt, "--mode", "json"], timeout_seconds)


def build_flagsmith_query_args(
    api_path: str,
    jq_projection: str | None = None,
    *,
    sdk: bool = False,
) -> list[str]:
    if re.fullmatch(r"api/v1/[A-Za-z0-9_./-]+", api_path) is None:
        raise ValueError("Only a Flagsmith API path beginning with api/v1/ is accepted")
    args = ["api", api_path, "--json"]
    if jq_projection:
        args.extend(["--jq", jq_projection])
    if sdk:
        args.append("--sdk")
    args.append("--no-input")
    return args


def format_flagsmith_query_command(
    api_path: str,
    jq_projection: str | None = None,
    *,
    sdk: bool = False,
) -> str:
    args = build_flagsmith_query_args(api_path, jq_projection, sdk=sdk)
    return " ".join(["flagsmith", *(shlex.quote(arg) for arg in args)])


def run_flagsmith_query(
    api_path: str,
    jq_projection: str | None = None,
    timeout_seconds: int = 15,
    sdk: bool = False,
) -> BridgeResult:
    args = build_flagsmith_query_args(api_path, jq_projection, sdk=sdk)
    executable = shutil.which("flagsmith")
    if executable is None:
        return BridgeResult(
            False, False, "", "Flagsmith CLI is unavailable; fail-closed offline mode."
        )
    return _run([executable, *args], timeout_seconds)


_FEATURE_NAME = re.compile(r"[A-Za-z0-9_-]{1,128}")
_CLIENT_ENVIRONMENT_KEY = re.compile(r"[A-Za-z0-9_-]{8,64}")


def build_flagsmith_flag_update_args(
    feature: str,
    *,
    project_id: int,
    environment_key: str,
    enabled: bool | None = None,
    weights: dict[str, float] | None = None,
) -> list[str]:
    """Arguments for a non-interactive `flagsmith flag update` on the environment default."""
    if _FEATURE_NAME.fullmatch(feature) is None:
        raise ValueError("Feature name contains unsupported characters")
    if project_id <= 0:
        raise ValueError("Project id must be positive")
    # The CLI takes the client-side key here; a server-side key is a secret and is refused.
    key_is_client_side = _CLIENT_ENVIRONMENT_KEY.fullmatch(environment_key) is not None
    if environment_key.startswith("ser.") or not key_is_client_side:
        raise ValueError("A client-side environment key is required for flag updates")
    if enabled is None and not weights:
        raise ValueError("Nothing to update")
    args = ["flag", "update", feature]
    if enabled is not None:
        args.append("--enable" if enabled else "--disable")
    for variant, weight in (weights or {}).items():
        if _FEATURE_NAME.fullmatch(variant) is None or not 0 <= weight <= 100:
            raise ValueError("Invalid variant weight")
        args.extend(["--weight", f"{variant}={weight:g}"])
    args.extend(["-p", str(project_id), "-e", environment_key, "--json", "--no-input", "--yes"])
    return args


def run_flagsmith_flag_update(
    feature: str,
    *,
    project_id: int,
    environment_key: str,
    enabled: bool | None = None,
    weights: dict[str, float] | None = None,
    timeout_seconds: int = 15,
) -> BridgeResult:
    args = build_flagsmith_flag_update_args(
        feature,
        project_id=project_id,
        environment_key=environment_key,
        enabled=enabled,
        weights=weights,
    )
    executable = shutil.which("flagsmith")
    if executable is None:
        return BridgeResult(False, False, "", "Flagsmith CLI is unavailable; remote write skipped.")
    return _run([executable, *args], timeout_seconds)


def run_flagsmith_gate(feature: str, timeout_seconds: int = 15) -> BridgeResult:
    executable = shutil.which("flagsmith")
    if executable is None:
        return BridgeResult(False, False, "", "Flagsmith CLI is unavailable; CI gate did not run.")
    if re.fullmatch(r"[A-Za-z0-9_-]+", feature) is None:
        raise ValueError("Feature name contains unsupported characters")
    return _run(
        [executable, "eval", feature, "--test", "--json", "--no-input"],
        timeout_seconds,
    )
