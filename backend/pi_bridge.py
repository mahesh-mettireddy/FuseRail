from __future__ import annotations

import re
import shlex
import shutil
import subprocess
from dataclasses import dataclass


@dataclass(frozen=True)
class BridgeResult:
    available: bool
    succeeded: bool
    output: str
    error: str | None = None


def _run(command: list[str], timeout_seconds: int) -> BridgeResult:
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
            check=False,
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
