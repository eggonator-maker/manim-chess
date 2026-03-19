"""
Pydantic mirrors of web/src/schemas/index.ts + engine/types.ts.

These are THE contract. The JSON produced by these models is
byte-for-byte compatible with the TypeScript types — camelCase field
names via alias, matching enums, matching optionality. Round-tripping a
GameRecord between TS frontend and Python backend must preserve every
field.

Two categories:
  - "Schema" types (BoardDefinition, PieceDefinition, GameRecord, …):
    these describe a game SETUP. Serialized to JSON and stored.
  - "Runtime" types (Piece, CandidateMove, PlayedMove): these describe
    a game IN PROGRESS. Held in memory by the engine; also serialized
    for the move-validation API so the frontend can render the result.
"""

from __future__ import annotations

from enum import IntEnum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
#  Shared config — every model dumps camelCase, accepts both cases on input
# ---------------------------------------------------------------------------

def _to_camel(s: str) -> str:
    parts = s.split("_")
    return parts[0] + "".join(p.title() for p in parts[1:])


class _Model(BaseModel):
    model_config = ConfigDict(
        alias_generator=_to_camel,
        populate_by_name=True,   # accept snake_case on input too
        frozen=True,             # engine state is immutable by design
    )


# ---------------------------------------------------------------------------
#  Primitives
# ---------------------------------------------------------------------------

# Matches TS `enum Color { WHITE = 0, BLACK = 1 }`.  Numeric values must
# match for JSON round-trip — a `CandidateMove.piece.color: 0` from the
# backend has to decode as `Color.WHITE` on the frontend.
class Color(IntEnum):
    WHITE = 0
    BLACK = 1

    def other(self) -> "Color":
        return Color.BLACK if self is Color.WHITE else Color.WHITE


# (file, rank).  Tuple in Python for hashability (dict keys); list in
# JSON because JSON has no tuples.  Pydantic converts automatically.
Square = tuple[int, int]
IntVec2 = tuple[int, int]

# "white" | "black" string form — what the JSON schemas use for
# human-readable position files.  Engine uses Color enum internally;
# serialization layer converts at the boundary.
ColorName = Literal["white", "black"]

GameOverReason = Literal["checkmate", "stalemate", "insufficient-material"]


# ---------------------------------------------------------------------------
#  Runtime types — live piece state, as held by GameState
# ---------------------------------------------------------------------------

class Piece(_Model):
    """A piece ON THE BOARD (as opposed to a PieceDefinition, which is a
    piece TYPE). Carries runtime state: where it faces, whether it's moved.
    """
    color: Color
    type_id: str
    facing: IntVec2
    has_moved: bool


class CandidateMove(_Model):
    """A move that COULD be played. Returned by ruleset.moves_from();
    sent to the frontend for highlighting."""
    origin: Square
    destination: Square
    piece: Piece
    capture: Piece | None
    promotion: str | None


class PlayedMove(_Model):
    """A move that WAS played. Carries the pre-move piece so undo can
    restore hasMoved=false / unpromote."""
    origin: Square
    destination: Square
    moved: Piece
    captured: Piece | None
    promoted_from: str | None
    uci: str


# ---------------------------------------------------------------------------
#  Piece definition schema — static, describes a piece TYPE
# ---------------------------------------------------------------------------

MovementKind = Literal["slide", "leap"]
MovementCapability = Literal["move", "capture"]


class _InitialPositionCondition(_Model):
    type: Literal["initialPosition"]


class _RankCondition(_Model):
    type: Literal["rank"]
    value: int


class _CustomCondition(_Model):
    type: Literal["custom"]
    id: str


# Discriminated union on `type` — mirrors the TS type.
MovementCondition = _InitialPositionCondition | _RankCondition | _CustomCondition


class MovementAtom(_Model):
    """One indivisible movement pattern. A piece's total moveset is the
    union of all its atoms. See rules.RuleSet for the interpreter."""
    kind: MovementKind
    vectors: list[IntVec2]
    # slide-only; None = topology default (nf*nr safety cap).
    range: int | None = None
    can: list[MovementCapability]
    # `if` is a keyword; pydantic alias lets the JSON stay `"if": {...}`.
    if_: MovementCondition | None = Field(None, alias="if")
    requires_empty: list[IntVec2] | None = None


class Glyphs(_Model):
    white: str
    black: str


class Promotion(_Model):
    # "last" = the last rank in the piece's facing direction, on a
    # non-periodic axis. Int = an absolute rank. Evaluated in
    # rules._promotion_rank.
    rank: int | Literal["last"]
    options: list[str]


class PieceDefinition(_Model):
    """Static description of a piece TYPE. Lives in GameRecord.pieces[]."""
    id: str
    name: str
    glyphs: Glyphs
    orientation: Literal["none", "forward"]
    is_royal: bool
    movement: list[MovementAtom]
    # Material value for evaluation. Optional because standard pieces
    # have hardcoded defaults (P=1, N=B=3, R=5, Q=9); custom pieces
    # SHOULD set this so the bot weights captures correctly.
    value: int | None = None
    promotion: Promotion | None = None
    # capture_resolution, protection — schema slots exist in TS; the
    # interpreter ignores them for MVP. Tolerate unknown keys so records
    # carrying them still load.
    model_config = ConfigDict(
        alias_generator=_to_camel,
        populate_by_name=True,
        frozen=True,
        extra="ignore",
    )


# ---------------------------------------------------------------------------
#  Board definition
# ---------------------------------------------------------------------------

TopologyId = Literal["flat", "cylinder", "torus", "mobius"]


class BoardDefinition(_Model):
    name: str
    topology: TopologyId
    n: int                      # files
    m: int | None = None        # ranks; defaults to n if omitted
    topology_params: dict[str, float] | None = None
    slider_range_overrides: dict[str, int] | None = None
    disabled_pieces: list[str] | None = None


# ---------------------------------------------------------------------------
#  Position definition
# ---------------------------------------------------------------------------

class Placement(_Model):
    square: IntVec2
    piece_type_id: str
    color: ColorName
    facing: IntVec2 | None = None
    has_moved: bool | None = None


class PositionDefinition(_Model):
    turn: ColorName
    placements: list[Placement]


# ---------------------------------------------------------------------------
#  Game record — the export/storage format
# ---------------------------------------------------------------------------

class GameMeta(_Model):
    title: str | None = None
    created_at: str | None = None
    players: dict[str, str] | None = None  # {"white": "alice", "black": "bob"}


class GameRecord(BaseModel):
    """One complete, replayable game. This is what lives in Game.record_json.

    NOT frozen — records are mutated in place by appending to .moves.
    The sub-objects (board, pieces, start) ARE frozen; moves is just a
    list of strings.
    """
    model_config = ConfigDict(
        alias_generator=_to_camel,
        populate_by_name=True,
    )

    version: Literal[1] = 1
    meta: GameMeta | None = None
    board: BoardDefinition
    pieces: list[PieceDefinition]
    start: PositionDefinition
    moves: list[str] = Field(default_factory=list)  # UCI strings
    result: GameOverReason | Literal["in-progress"] | None = "in-progress"

    def model_dump_json_compat(self) -> dict[str, Any]:
        """Dump with camelCase aliases — wire format."""
        return self.model_dump(by_alias=True, exclude_none=True)
