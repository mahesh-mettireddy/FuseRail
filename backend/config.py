from __future__ import annotations

import importlib.util
import os
import shutil
from dataclasses import dataclass

from dotenv import load_dotenv

load_dotenv()


@dataclass(frozen=True)
class Settings:
    flagsmith_environment_key: str | None
    google_api_key: str | None
    groq_api_key: str | None
    flagsmith_available: bool
    flagsmith_cli_available: bool
    pi_available: bool
    cors_origins: tuple[str, ...]
    # Admin API key: enables remote flag writes (kill switch, promotion). Optional.
    flagsmith_api_key: str | None = None


def load_settings() -> Settings:
    key = os.getenv("FLAGSMITH_ENVIRONMENT_KEY", "").strip() or None
    origins = tuple(
        origin.strip()
        for origin in os.getenv(
            "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
        ).split(",")
        if origin.strip()
    )
    return Settings(
        flagsmith_environment_key=key,
        google_api_key=os.getenv("GOOGLE_API_KEY", "").strip() or None,
        groq_api_key=os.getenv("GROQ_API_KEY", "").strip() or None,
        flagsmith_available=importlib.util.find_spec("flagsmith") is not None,
        flagsmith_cli_available=shutil.which("flagsmith") is not None,
        pi_available=shutil.which("pi") is not None,
        cors_origins=origins,
        flagsmith_api_key=os.getenv("FLAGSMITH_API_KEY", "").strip() or None,
    )
