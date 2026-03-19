"""
GameRecord → LoadedGame — the single hydration entrypoint.

One call to load_game_record() gives you everything the API, the worker,
a standalone script, or a test needs: the topology, the ruleset, the
piece catalogue, the current state, and the move history. Bot and eval
functions take a LoadedGame so they see the full context — topology
shape, custom piece values, board-level slider caps, everything.

Hydration is replay-based: start from record.start, apply each UCI move
in record.moves. That's O(plies × pieces) per load — cheap at MVP game
lengths, and it means the derived state CANNOT drift from the recorded
moves (no "state says e4 but moves[] is empty" bugs).
"""

from __future__ import annotations

from dataclasses import dataclass

from .notation import parse_uci
from .rules import RuleSet
from .schemas import GameRecord, PieceDefinition, PlayedMove
from .state import GameState, apply_move, state_from_position
from .topology import BoardTopology, build_topology


@dataclass(frozen=True)
class LoadedGame:
    """Full game context, hydrated from one GameRecord.

    This is the object that crosses the engine→consumer boundary.
    Everything a bot or evaluator needs is in here — no extra DB
    lookups, no global state.

    Mirrors web/src/engine/serialization.ts:LoadedGame.
    """
    record: GameRecord
    """The original record. Carries board.sliderRangeOverrides,
       board.disabledPieces, and board.topologyParams — the board-level
       rule knobs a bot has to respect."""

    topology: BoardTopology
    """step(), ray(), periodic, nf, nr. Rules call these to walk
       squares. A bot doing its own search would call apply_move()
       which goes through the same topology."""

    ruleset: RuleSet
    """moves_from(), legal_moves(), is_in_check(), game_over().
       Already constructed with slider caps + disabled pieces applied."""

    piece_defs: dict[str, PieceDefinition]
    """id → definition. Eval reads .value for material; bot reads
       .is_royal for threat detection, .value for capture weighting."""

    state: GameState
    """Current position, after replaying every move in record.moves."""

    move_log: list[PlayedMove]
    """Every ply, oldest first. Carries captured pieces so eval can
       reconstruct material-over-time without re-walking positions."""


def load_game_record(record: GameRecord) -> LoadedGame:
    topology = build_topology(record.board)

    piece_defs = {pd.id: pd for pd in record.pieces}

    ruleset = RuleSet(
        record.pieces,
        slider_range_overrides=record.board.slider_range_overrides or {},
        disabled_pieces=set(record.board.disabled_pieces or []),
    )

    state = state_from_position(topology, record.start)
    move_log: list[PlayedMove] = []
    for uci in record.moves:
        origin, dest, promo = parse_uci(uci, topology.nf, topology.nr)
        state, played = apply_move(state, origin, dest, promo)
        move_log.append(played)

    return LoadedGame(
        record=record,
        topology=topology,
        ruleset=ruleset,
        piece_defs=piece_defs,
        state=state,
        move_log=move_log,
    )
