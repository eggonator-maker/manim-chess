"""
Auth endpoint tests — dev mode.

Token mode isn't exercised here because flipping AUTH_MODE mid-test
means clearing the settings cache AND rebuilding the TestClient, which
the current fixture doesn't support. Token mode is simple enough (one
password check + one token lookup) that the dev-mode coverage of the
dependency wiring is the valuable part.
"""

from __future__ import annotations


def test_me_auto_creates_user(client):
    """Dev mode: X-User-Id header is trusted, user auto-created."""
    client.headers["X-User-Id"] = "newbie"
    r = client.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "newbie"
    assert body["id"]  # got a uuid


def test_me_default_guest(client):
    """No X-User-Id → default 'guest' user."""
    # Explicitly clear any header set by another fixture
    client.headers.pop("X-User-Id", None)
    r = client.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json()["username"] == "guest"


def test_me_same_user_twice(client):
    """Repeat calls with the same header return the same user id."""
    client.headers["X-User-Id"] = "repeat"
    first = client.get("/api/auth/me").json()
    second = client.get("/api/auth/me").json()
    assert first["id"] == second["id"]


def test_login_dev_mode(client):
    """Dev-mode login is a no-op that echoes the username (no token)."""
    r = client.post("/api/auth/login", json={"username": "alice", "password": "irrelevant"})
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "alice"
    assert body["token"] is None


def test_register_dev_mode(client):
    """Dev-mode register is also a no-op — same shape as login."""
    r = client.post("/api/auth/register", json={"username": "eve", "password": "anything"})
    assert r.status_code == 200
    assert r.json()["username"] == "eve"


def test_login_event_logged(client):
    """Every get_current_user() call writes a LoginEvent row."""
    client.headers["X-User-Id"] = "tracker"
    # Three authenticated requests → three events.
    client.get("/api/auth/me")
    client.get("/api/auth/me")
    client.get("/api/games")  # also authenticated → also logged

    # Verify by querying the DB directly (no API for this — it's an
    # audit log, not a feature).
    from chess_api.db import SessionLocal
    from chess_api.models import LoginEvent, User
    with SessionLocal() as db:
        user = db.query(User).filter(User.username == "tracker").one()
        events = db.query(LoginEvent).filter(LoginEvent.user_id == user.id).all()
        assert len(events) == 3
