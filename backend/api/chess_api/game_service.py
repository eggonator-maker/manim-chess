"""
Game ↔ engine bridge.

Routers don't touch chess_engine directly — they call these helpers.
Keeps the load/save boilerplate in one place so the move endpoint
isn't 80% "parse JSON, build record, dump JSON" and 20% logic.

The pattern for every mutation:
  1. fetch Game row
  2. hydrate LoadedGame from record_json (replay-based — state CAN'T drift)
  3. do the thing (validate/apply move, whatever)
  4. write record_json back, update denormalised columns, commit

Hydration is O(plies) per request. Fine for MVP; if it ever bites,
the fix is a state-snapshot column, not a cache layer.
"""

from __future__ import annotations

import json
from typing import Any

from chess_engine import (
    GameRecord,
    LoadedGame,
    PieceDefinition,
    PositionDefinition,
    build_cylinder,
    build_flat,
    build_torus,
    load_game_record,
    standard_pieces,
    state_to_position,
)

from .models import Game


# ---------------------------------------------------------------------------
#  Load / save — the two functions every router path calls
# ---------------------------------------------------------------------------

def load(game: Game) -> LoadedGame:
    """Game row → fully hydrated engine context."""
    record = GameRecord.model_validate_json(game.record_json)
    return load_game_record(record)


def save(game: Game, loaded: LoadedGame) -> None:
    """Write the (possibly-mutated) record back to the row and refresh
    the denormalised columns. Caller commits."""
    # Record holds the canonical move list; loaded.state is derived
    # from it. We trust record.moves, not loaded.move_log, because the
    # move endpoint appends to record.moves directly (UCI string) and
    # then re-hydrates to get the new state.
    game.record_json = loaded.record.model_dump_json(by_alias=True, exclude_none=True)
    game.ply = len(loaded.record.moves)
    game.result = loaded.ruleset.game_over(loaded.state)


# ---------------------------------------------------------------------------
#  Game creation
# ---------------------------------------------------------------------------

_PRESET_BUILDERS = {
    "flat": build_flat,
    "cylinder": build_cylinder,
    "torus": build_torus,
}


def build_record(
    topology: str,
    n: int,
    m: int | None,
    pieces: list[PieceDefinition] | None,
    start: PositionDefinition | None = None,
) -> GameRecord:
    """Construct a fresh GameRecord from POST /games inputs.

    If `pieces` is given (custom ruleset), we call the preset builder
    with that list — the builder handles slider caps and inset-for-torus
    so we don't duplicate that logic. If not given, standard six.

    If `start` is given (ruleset-authored layout), it's passed through
    as-is — the builder skips `standard_start_position()` and the torus
    inset. The user drew those positions; they get them verbatim.
    """
    builder = _PRESET_BUILDERS.get(topology)
    if builder is None:
        raise ValueError(f"unknown topology: {topology!r}")

    kw: dict[str, Any] = {}
    if pieces is not None:
        kw["pieces"] = pieces
    if start is not None:
        kw["start"] = start

    return builder(n, m, **kw)


# ---------------------------------------------------------------------------
#  Wire-format dump — what GET /games/{id}/state returns
# ---------------------------------------------------------------------------

def dump_state(loaded: LoadedGame) -> dict[str, Any]:
    """State payload for the frontend.

    Includes the FULL record (board/pieces/start/moves) plus the
    derived current position. The frontend already knows how to hydrate
    a GameRecord (web/src/engine/serialization.ts:loadGameRecord) — so
    sending the record lets client-side move prediction work without
    us having to serialise every GameState field by hand.

    The `position` block is a convenience: it's state_to_position() on
    the current state, so a client that DOESN'T want to replay can just
    drop those pieces straight onto the board.
    """
    pos = state_to_position(loaded.state)
    over = loaded.ruleset.game_over(loaded.state)
    in_check = loaded.ruleset.is_in_check(loaded.state) if over is None else False

    return {
        "record": json.loads(loaded.record.model_dump_json(by_alias=True, exclude_none=True)),
        "ply": len(loaded.record.moves),
        "turn": "white" if pos.turn == "white" else "black",
        "position": json.loads(pos.model_dump_json(by_alias=True, exclude_none=True)),
        "inCheck": in_check,
        "gameOver": over,
    }


def dump_candidate_move(m) -> dict[str, Any]:
    """CandidateMove → wire dict. Pydantic model_dump with camelCase."""
    return json.loads(m.model_dump_json(by_alias=True, exclude_none=False))


# ---------------------------------------------------------------------------
#  Ruleset (de)serialisation
# ---------------------------------------------------------------------------

def parse_pieces(raw: list[dict[str, Any]]) -> list[PieceDefinition]:
    """Validate a list of piece dicts from the request body.
    Raises pydantic.ValidationError on bad shapes — let the router turn
    that into a 422."""
    return [PieceDefinition.model_validate(d) for d in raw]


def parse_start(raw: dict[str, Any]) -> PositionDefinition:
    """Validate a PositionDefinition dict from a request body."""
    return PositionDefinition.model_validate(raw)


def dump_pieces(defs: list[PieceDefinition]) -> list[dict[str, Any]]:
    return [
        json.loads(pd.model_dump_json(by_alias=True, exclude_none=True))
        for pd in defs
    ]


def standard_pieces_json() -> list[dict[str, Any]]:
    """The reference six, as wire dicts. Used by GET /rulesets/standard."""
    return dump_pieces(standard_pieces())
