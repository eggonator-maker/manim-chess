"""
Authentication dependency.

Two modes, switched by settings.AUTH_MODE:

  dev    Trust the X-User-Id header. Auto-create the user if missing.
         Zero friction for local hacking; one header and you're in.

  token  Bearer token in the Authorization header. Token is an opaque
         string stored on the User row, minted at login. Not JWT —
         just a DB lookup per request. Simple to reason about; easy
         to revoke (null the column).

Both modes log every invocation to the login_events table.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException, Request
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from .config import Settings, get_settings
from .db import get_db
from .models import LoginEvent, User

_pwd = CryptContext(schemes=["bcrypt"], deprecated="auto")


def hash_password(plain: str) -> str:
    return _pwd.hash(plain)


def verify_password(plain: str, hashed: str) -> bool:
    return _pwd.verify(plain, hashed)


# ---------------------------------------------------------------------------
#  Dev mode — header trust
# ---------------------------------------------------------------------------

def _get_or_create_dev_user(db: Session, username: str) -> User:
    user = db.query(User).filter(User.username == username).one_or_none()
    if user is None:
        user = User(username=username)
        db.add(user)
        db.flush()  # populate user.id without committing yet
    return user


# ---------------------------------------------------------------------------
#  Token mode — bearer lookup
# ---------------------------------------------------------------------------

def _extract_bearer(request: Request) -> str | None:
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip() or None
    return None


# ---------------------------------------------------------------------------
#  The dependency
# ---------------------------------------------------------------------------

def get_current_user(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    if settings.AUTH_MODE == "dev":
        uid = request.headers.get("X-User-Id", "guest")
        user = _get_or_create_dev_user(db, uid)
    else:  # token mode
        token = _extract_bearer(request)
        if token is None:
            raise HTTPException(401, "Missing bearer token")
        user = db.query(User).filter(User.token == token).one_or_none()
        if user is None:
            raise HTTPException(401, "Invalid token")

    # Log the event. We piggy-back on the same session/commit as the
    # main request so a failed request (exception after this point)
    # rolls back the event too — which is fine, we don't need an
    # audit of rejected requests in the MVP.
    ip = request.client.host if request.client else None
    db.add(LoginEvent(user_id=user.id, ip=ip))
    db.commit()
    return user
