"""
Request/response DTOs. Wire shapes — what the frontend actually sends.

These are NOT the engine's pydantic models. Engine schemas describe
game STATE; these describe HTTP MESSAGES. There's overlap (GameRecord
flows through both) but the separation keeps the engine free of "move
request" concepts.

camelCase aliasing matches the engine convention so the frontend sees
one naming style everywhere.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


def _to_camel(s: str) -> str:
    parts = s.split("_")
    return parts[0] + "".join(p.title() for p in parts[1:])


class _Msg(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)


# ---------------------------------------------------------------------------
#  Auth
# ---------------------------------------------------------------------------

class RegisterRequest(_Msg):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=4, max_length=128)


class LoginRequest(_Msg):
    username: str
    password: str


class TokenResponse(_Msg):
    token: str
    user_id: str
    username: str


class MeResponse(_Msg):
    id: str
    username: str


# ---------------------------------------------------------------------------
#  Games — create
# ---------------------------------------------------------------------------

class CreateGameRequest(_Msg):
    """POST /games payload.

    Three ways to specify the board/pieces:
      1. `topology` + optional `nf`/`nr`        → preset (standard pieces)
      2. `ruleset_id`                            → a saved Ruleset's pieces
      3. `record`                                → a full GameRecord inline

    Seat assignment: `vs = "human"` (hot-seat, both seats = creator) or
    `vs = "bot"` (creator takes white, bot takes black). A future
    multiplayer flow would add `vs = "open"` to leave black unseated.
    """

    # --- simple preset path ---
    topology: Literal["flat", "cylinder", "torus"] | None = None
    nf: int = 8
    nr: int | None = None
    ruleset_id: str | None = None
    # --- full-control path ---
    record: dict[str, Any] | None = None  # raw GameRecord JSON

    # --- seating ---
    vs: Literal["human", "bot"] = "human"
    bot_strategy: Literal["random", "weighted", "greedy"] | None = "weighted"
    play_as: Literal["white", "black"] = "white"


class GameSummary(_Msg):
    """What /games (list) and POST /games return."""
    id: str
    white_user_id: str | None
    black_user_id: str | None
    ply: int
    result: str | None
    board_name: str
    topology: str
    created_at: str


class GameDetail(GameSummary):
    """What GET /games/{id} returns — the full record inline."""
    record: dict[str, Any]


# ---------------------------------------------------------------------------
#  Games — play
# ---------------------------------------------------------------------------

Square = tuple[int, int]


class LegalMovesRequest(_Msg):
    square: Square


class LegalMovesResponse(_Msg):
    moves: list[dict[str, Any]]  # list[CandidateMove], dumped via engine


class MoveRequest(_Msg):
    origin: Square
    destination: Square
    promotion: str | None = None


class MoveResponse(_Msg):
    ok: Literal[True]
    move: dict[str, Any]         # CandidateMove
    ply: int
    result: str | None
    bot_job_id: str | None       # set if the opponent is a bot


class MoveRejected(_Msg):
    ok: Literal[False]
    reason: str


# ---------------------------------------------------------------------------
#  Rulesets
# ---------------------------------------------------------------------------

class RulesetCreate(_Msg):
    name: str = Field(min_length=1, max_length=128)
    pieces: list[dict[str, Any]]  # list[PieceDefinition]


class RulesetOut(_Msg):
    id: str
    name: str
    owner_id: str
    pieces: list[dict[str, Any]]
    created_at: str


# ---------------------------------------------------------------------------
#  Jobs
# ---------------------------------------------------------------------------

class JobEnqueued(_Msg):
    job_id: str


class JobStatus(_Msg):
    job_id: str
    status: Literal["queued", "started", "finished", "failed", "unknown"]
    result: Any | None
