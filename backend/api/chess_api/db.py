"""
SQLAlchemy wiring. Declarative base + session factory + FastAPI
dependency. Engine construction is deferred to first use so tests can
set DATABASE_URL before importing anything that touches the DB.
"""

from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings


class Base(DeclarativeBase):
    pass


# Lazy engine/session construction — reading get_settings() at import
# time would freeze DATABASE_URL before tests get a chance to override.
_engine = None
_SessionLocal: sessionmaker[Session] | None = None


def _get_engine():
    global _engine
    if _engine is None:
        s = get_settings()
        # check_same_thread=False is the standard workaround for sqlite
        # under FastAPI (multiple threads hit the same connection pool).
        # Harmless for Postgres — connect_args is silently ignored.
        kw = {}
        if s.DATABASE_URL.startswith("sqlite"):
            kw["connect_args"] = {"check_same_thread": False}
        _engine = create_engine(s.DATABASE_URL, **kw)
    return _engine


def SessionLocal() -> Session:  # noqa: N802 — match the idiomatic SQLAlchemy name
    global _SessionLocal
    if _SessionLocal is None:
        _SessionLocal = sessionmaker(bind=_get_engine(), autoflush=False, autocommit=False)
    return _SessionLocal()


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency — one session per request, rolled back on
    uncaught exceptions."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    """Create all tables. Idempotent. Called from the app lifespan
    hook AND from the worker entrypoint (whichever process starts
    first wins; both see the tables on their next query)."""
    Base.metadata.create_all(bind=_get_engine())


def _reset_for_tests() -> None:
    """Test-only: throw away the cached engine so the next get_db()
    picks up whatever DATABASE_URL the test conftest set."""
    global _engine, _SessionLocal
    _engine = None
    _SessionLocal = None
