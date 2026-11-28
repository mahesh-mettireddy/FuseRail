from __future__ import annotations

import importlib.util
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass

from dotenv import load_dotenv

load_dotenv()


@dataclass(frozen=True)
class Check:
    name: str
    available: bool
    detail: str
    required: bool = False


def command_check(name: str, args: list[str], optional: bool = True) -> Check:
    executable = shutil.which(name)
    if executable is None:
        return Check(name, False, "not installed; offline mode remains available", not optional)
    try:
        result = subprocess.run(
            [executable, *args],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return Check(name, False, f"check failed: {type(exc).__name__}", not optional)
    if result.returncode != 0:
        detail = result.stderr.strip() or f"exited with status {result.returncode}"
        return Check(name, False, detail, not optional)
    return Check(name, True, "available")


def main() -> int:
    checks = [
        Check(
            "Python",
            sys.version_info >= (3, 11),
            f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
            True,
        ),
        command_check("node", ["--version"]),
        command_check("npm.cmd" if os.name == "nt" else "npm", ["--version"]),
        Check(
            "Flagsmith SDK",
            importlib.util.find_spec("flagsmith") is not None,
            "installed"
            if importlib.util.find_spec("flagsmith") is not None
            else "not installed; feature defaults remain false",
        ),
        command_check("flagsmith", ["api", "--help"]),
        command_check("pi", ["--help"]),
        Check(
            "Flagsmith server-side key",
            bool(os.getenv("FLAGSMITH_ENVIRONMENT_KEY", "").startswith("ser.")),
            "configured"
            if os.getenv("FLAGSMITH_ENVIRONMENT_KEY", "").startswith("ser.")
            else "missing; DefaultFlag(False) active",
        ),
        Check(
            "LLM providers",
            bool(os.getenv("GOOGLE_API_KEY") or os.getenv("GROQ_API_KEY")),
            "optional key configured"
            if os.getenv("GOOGLE_API_KEY") or os.getenv("GROQ_API_KEY")
            else "no keys; deterministic responder active",
        ),
    ]
    for check in checks:
        status = "OK" if check.available else "OPTIONAL" if not check.required else "FAIL"
        print(f"[{status}] {check.name}: {check.detail}")
    offline = any(
        check.name in {"Flagsmith server-side key", "Flagsmith SDK"} and not check.available
        for check in checks
    )
    if offline:
        print("[MODE] Fail-closed - offline replay")
    return 1 if any(check.required and not check.available for check in checks) else 0


if __name__ == "__main__":
    raise SystemExit(main())
