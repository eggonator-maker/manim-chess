"""
Runtime configuration. All knobs come from environment variables so
the same image works in docker-compose dev and any prod orchestrator.
"""

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # ---- database ---------------------------------------------------
    # Default is a local sqlite file — good for `pytest` and
    # single-process dev. docker-compose overrides to a volume-mounted
    # sqlite so api and worker share the same file.
    DATABASE_URL: str = "sqlite:///./chess.db"

    # ---- redis / rq -------------------------------------------------
    REDIS_URL: str = "redis://localhost:6379/0"

    # ---- auth -------------------------------------------------------
    # "dev": trust the X-User-Id header (auto-create user if missing).
    #   Frictionless for local dev; obviously not for public deployment.
    # "token": Bearer token in Authorization header, minted on login.
    AUTH_MODE: Literal["dev", "token"] = "dev"

    # Token-mode only. 32 random bytes hex in prod (keep out of git).
    SECRET_KEY: str = "dev-secret-change-me"

    # ---- CORS -------------------------------------------------------
    # The vite dev server runs on :5442. Wildcard in dev mode is fine —
    # the dev-mode auth is already wide open.
    CORS_ORIGINS: list[str] = ["http://localhost:5442", "http://127.0.0.1:5442"]


@lru_cache
def get_settings() -> Settings:
    """Cached singleton. FastAPI dependencies call this per-request
    but lru_cache makes it effectively module-global. Tests that need
    to override settings clear the cache and set env vars first."""
    return Settings()
