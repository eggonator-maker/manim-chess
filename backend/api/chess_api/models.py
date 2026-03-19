"""
ORM models.

The `Game.record_json` column is the ONE source of truth for game
state. It holds a full `chess_engine.GameRecord` — topology, pieces,
start position, move list. Everything else on the Game row (ply,
result) is denormalised from that JSON purely so we can query/filter
without parsing every row.
"""

from __future__ import annotations

import secrets
import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------------------
#  User
# ---------------------------------------------------------------------------

class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)

    # Token-mode auth. NULL in dev mode (header trust). On token-mode
    # login we mint a fresh token and store it here — no JWT, just an
    # opaque bearer looked up on every request. Simple; good enough for
    # the MVP; swap for JWT when you want stateless auth.
    token: Mapped[str | None] = mapped_column(String(64), unique=True, index=True, default=None)

    # Passlib bcrypt hash. NULL for dev-mode users that were
    # auto-created from an X-User-Id header and never registered.
    password_hash: Mapped[str | None] = mapped_column(String(128), default=None)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    def mint_token(self) -> str:
        """Generate, store, and return a fresh bearer token."""
        t = secrets.token_urlsafe(32)
        self.token = t
        return t


# Sentinel "user id" for the bot seat. NOT a row in the users table —
# just a magic string that game.white_user_id / black_user_id can hold
# to mean "this seat is the computer". Routers test for this literal
# to decide whether to auto-enqueue a bot-move job after a human moves.
BOT_SENTINEL = "__bot__"


# ---------------------------------------------------------------------------
#  LoginEvent — append-only log of auth-dependency invocations
# ---------------------------------------------------------------------------

class LoginEvent(Base):
    """One row per get_current_user() call. 'Login event' is a slight
    misnomer — in dev mode there's no explicit login, so this actually
    logs every authenticated request. Fine for an audit trail; filter
    by window if you want unique sessions."""
    __tablename__ = "login_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    ip: Mapped[str | None] = mapped_column(String(64), default=None)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


# ---------------------------------------------------------------------------
#  Game
# ---------------------------------------------------------------------------

class Game(Base):
    __tablename__ = "games"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)

    # Seats. NULL = open seat (human can join). BOT_SENTINEL = computer.
    # Anything else = a users.id.
    white_user_id: Mapped[str | None] = mapped_column(String(36), index=True, default=None)
    black_user_id: Mapped[str | None] = mapped_column(String(36), index=True, default=None)

    # Only meaningful when one seat is BOT_SENTINEL.
    bot_strategy: Mapped[str | None] = mapped_column(String(16), default=None)

    # The full GameRecord. One column, one source of truth.
    # Derived fields below are just query conveniences.
    record_json: Mapped[str] = mapped_column(Text)

    # len(record.moves), denormalised so the bot staleness guard
    # doesn't have to parse the whole JSON blob.
    ply: Mapped[int] = mapped_column(Integer, default=0)

    # "checkmate" / "stalemate" / "insufficient-material" / NULL.
    # Mirrors what ruleset.game_over() returns on the current state.
    result: Mapped[str | None] = mapped_column(String(32), default=None)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    # ---- evaluation cache -------------------------------------------
    # evaluate_history() is pure, so if ply hasn't changed since the
    # last run we can return the cached curve without recomputing.
    eval_cache_json: Mapped[str | None] = mapped_column(Text, default=None)
    eval_cache_ply: Mapped[int | None] = mapped_column(Integer, default=None)


# ---------------------------------------------------------------------------
#  MatchRequest — open game proposals in the lobby
# ---------------------------------------------------------------------------

class MatchRequest(Base):
    """A "want to play?" posted to the lobby. Anyone who isn't the
    creator can accept it → a Game is created with both seated, the
    request row is deleted, both players get a WebSocket notification.

    We store enough board/ruleset detail on the row that the lobby can
    render "Flat 8×8 · standard pieces · alice plays white" without a
    round-trip per entry. When accepted, these fields flow straight
    into build_record().

    No status column. Open = row exists; accepted/cancelled = row gone.
    If alice's browser is closed when bob accepts, she misses the WS
    event — but the game is in her /games list, so she'll see it next
    time she opens the lobby. Simpler than tracking accepted-but-
    unacknowledged state.
    """
    __tablename__ = "match_requests"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    creator_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)

    # Denormalised username — saves a join on the lobby list endpoint,
    # which is the hot path (hit on every WS-triggered refetch).
    creator_name: Mapped[str] = mapped_column(String(64))

    # Which seat the creator wants. Joiner gets the other.
    creator_plays: Mapped[str] = mapped_column(String(8), default="white")

    # Board config. Same shape as CreateGameRequest so the accept
    # endpoint can feed build_record() directly.
    topology: Mapped[str] = mapped_column(String(16), default="flat")
    n: Mapped[int] = mapped_column(Integer, default=8)
    m: Mapped[int | None] = mapped_column(Integer, default=None)

    # Ruleset: either a saved ruleset id OR the standard six. We DON'T
    # support inline-pieces here (the create-game path does) because
    # serialising a full PieceDefinition[] into the lobby WS payload
    # is noisy, and a custom ruleset you want to play against a stranger
    # is probably worth saving anyway.  ruleset_name is denormalised so
    # the lobby shows "Nightriders" not a uuid.
    ruleset_id: Mapped[str | None] = mapped_column(String(36), default=None)
    ruleset_name: Mapped[str | None] = mapped_column(String(128), default=None)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


# ---------------------------------------------------------------------------
#  Ruleset — a saved PieceDefinition[] bundle
# ---------------------------------------------------------------------------

class Ruleset(Base):
    """A named list of PieceDefinitions. POST /games can reference one
    of these by id instead of inlining the full pieces array. The
    record_json stored on the game still inlines the pieces (games are
    self-contained for replay) — the ruleset row is just a template."""
    __tablename__ = "rulesets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))

    # JSON-serialised list[PieceDefinition]. We don't normalise into
    # separate piece/atom/vector tables — this is a document, it's read
    # and written as a unit, and the engine validates it on load.
    pieces_json: Mapped[str] = mapped_column(Text)

    # Starting layout. Optional — null means "use standard_start_position,
    # which requires piece IDs to include the standard six". If present,
    # (start_n, start_m) are the authoring dimensions and games using this
    # ruleset are locked to that size.
    start_json: Mapped[str | None] = mapped_column(Text, default=None)
    start_n: Mapped[int | None] = mapped_column(Integer, default=None)
    start_m: Mapped[int | None] = mapped_column(Integer, default=None)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)
