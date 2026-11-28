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
    return BridgeResult(
        available=True,
        succeeded=result.returncode == 0,
        output=result.stdout,
        error=None if result.returncode == 0 else f"Command exited with status {result.returncode}",
    )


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
