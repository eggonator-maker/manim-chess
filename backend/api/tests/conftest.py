"""
Test harness: in-memory sqlite, dev-mode auth, fresh schema per test.

The trick is ordering — everything that touches the DB engine is
lazily initialised (see db.py), so we can set DATABASE_URL and clear
the lru_cache on get_settings() *before* the app first builds its
engine. No monkeypatching of module globals needed.

Each test gets a fresh sqlite file (not :memory: — that doesn't share
across connections and FastAPI's thread pool opens several). tmp_path
gives us per-test isolation and auto-cleanup.
"""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client(tmp_path, monkeypatch):
    # ---- env BEFORE any chess_api import that reads settings -------
    db_file = tmp_path / "test.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file}")
    monkeypatch.setenv("AUTH_MODE", "dev")
    # Silence the "change me" secret in test output
    monkeypatch.setenv("SECRET_KEY", "test-secret")

    # ---- reset cached singletons -----------------------------------
    # Settings is lru_cached; db._engine is lazily built. Clear both
    # so they pick up the env we just set.
    from chess_api.config import get_settings
    get_settings.cache_clear()

    from chess_api import db
    db._reset_for_tests()

    # ---- now the app sees our settings -----------------------------
    from chess_api.main import app

    # Lifespan init_db() fires on TestClient enter → schema created.
    with TestClient(app) as c:
        yield c

    # tmp_path cleanup happens automatically; reset the singletons so
    # the NEXT test's env takes effect.
    get_settings.cache_clear()
    db._reset_for_tests()


@pytest.fixture
def fakeredis_sync(client):
    """Point the queue module at a fakeredis connection with sync=True.

    sync=True means `queue.enqueue(...)` executes the task function
    inline and stores the result, so tests can assert on job.result
    without running a separate worker process.

    Depends on `client` purely for ordering: the client fixture sets
    DATABASE_URL and resets the db engine, and worker tasks open their
    own SessionLocal() — we need that reset to have happened first.

    Yields the fakeredis connection so tests can Job.fetch() against it.
    """
    import fakeredis

    from chess_api import queue as q

    conn = fakeredis.FakeRedis()
    q._reset_for_tests(conn, sync=True)
    yield conn
    q._reset_for_tests(None)


@pytest.fixture
def alice(client):
    """A TestClient with X-User-Id pre-set. Dev-mode auth trusts it."""
    client.headers.update({"X-User-Id": "alice"})
    return client


@pytest.fixture
def bob(client):
    """Second user on the SAME client/db. Use by swapping headers:
    bob.headers['X-User-Id'] = 'bob' before a call if you need to
    alternate within one test."""
    # Can't have two TestClients sharing a db file cleanly because
    # each enters the lifespan. Instead, alternate X-User-Id on one
    # client. Tests that need both users swap headers explicitly.
    client.headers.update({"X-User-Id": "bob"})
    return client
