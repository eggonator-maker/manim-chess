"""
Auth endpoints.

Routes
  POST /auth/register   — token mode only; create user + password hash
  POST /auth/login      — token mode: check password, mint token
                          dev mode:   no-op (header trust), returns username
  GET  /auth/me         — whoami; triggers a LoginEvent like everything else

Dev-mode register/login are soft no-ops that return 200 so the frontend
can unconditionally call them without checking AUTH_MODE. The response
shape is the same in both modes — dev mode just omits the token.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..auth import get_current_user, hash_password, verify_password
from ..config import Settings, get_settings
from ..db import get_db
from ..models import User

router = APIRouter(prefix="/auth", tags=["auth"])


# ---------------------------------------------------------------------------
#  Request / response shapes
# ---------------------------------------------------------------------------

class Credentials(BaseModel):
    username: str
    password: str


class AuthResponse(BaseModel):
    id: str
    username: str
    token: str | None = None  # populated in token mode only


class MeResponse(BaseModel):
    id: str
    username: str


# ---------------------------------------------------------------------------
#  Register
# ---------------------------------------------------------------------------

@router.post("/register", response_model=AuthResponse)
def register(
    creds: Credentials,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    if settings.AUTH_MODE == "dev":
        # Dev mode — header trust. Registration is meaningless; accept
        # it anyway so the frontend's "sign up" button works uniformly.
        # Auto-create if missing, same as get_current_user does.
        user = db.query(User).filter(User.username == creds.username).one_or_none()
        if user is None:
            user = User(username=creds.username)
            db.add(user)
            db.commit()
        return AuthResponse(id=user.id, username=user.username, token=None)

    # Token mode — real registration.
    existing = db.query(User).filter(User.username == creds.username).one_or_none()
    if existing is not None:
        raise HTTPException(409, "Username already taken")
    if len(creds.password) < 4:
        # Not a real password policy — just catching empty/whitespace.
        raise HTTPException(400, "Password too short")

    user = User(
        username=creds.username,
        password_hash=hash_password(creds.password),
    )
    user.mint_token()  # Log the user in immediately.
    db.add(user)
    db.commit()
    return AuthResponse(id=user.id, username=user.username, token=user.token)


# ---------------------------------------------------------------------------
#  Login
# ---------------------------------------------------------------------------

@router.post("/login", response_model=AuthResponse)
def login(
    creds: Credentials,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    if settings.AUTH_MODE == "dev":
        # Dev mode — same as register. The frontend sets X-User-Id to
        # whatever username this returned and that's the "session".
        user = db.query(User).filter(User.username == creds.username).one_or_none()
        if user is None:
            user = User(username=creds.username)
            db.add(user)
            db.commit()
        return AuthResponse(id=user.id, username=user.username, token=None)

    # Token mode — verify password, rotate token.
    user = db.query(User).filter(User.username == creds.username).one_or_none()
    if user is None or user.password_hash is None:
        raise HTTPException(401, "Invalid credentials")
    if not verify_password(creds.password, user.password_hash):
        raise HTTPException(401, "Invalid credentials")

    # Minting a fresh token on every login implicitly revokes the old
    # one (single-session semantics). If you want multi-device later,
    # tokens become a separate table instead of a User column.
    user.mint_token()
    db.commit()
    return AuthResponse(id=user.id, username=user.username, token=user.token)


# ---------------------------------------------------------------------------
#  Whoami
# ---------------------------------------------------------------------------

@router.get("/me", response_model=MeResponse)
def me(user: User = Depends(get_current_user)):
    # get_current_user already did the mode-appropriate auth check AND
    # logged a LoginEvent. Nothing left to do here.
    return MeResponse(id=user.id, username=user.username)
