"""
Position evaluation — material-balance stub.

The stub is honest about what it is: piece-counting. But the SIGNATURES
are designed for a real engine. evaluate_history() takes the full
LoadedGame so when the engine team swaps in actual positional analysis
they already have topology, ruleset, and move history in hand — no
signature changes, no worker-task refactor.

Custom piece values: PieceDefinition.value if set, else the standard
table for K/Q/R/B/N/P, else 6 as a placeholder (roughly rook-ish;
custom pieces tend to be powerful-ish, and underweighting them makes
the greedy bot ignore threats it shouldn't).
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .schemas import Color, GameOverReason, PieceDefinition
from .serialization import LoadedGame
from .state import GameState, apply_move, state_from_position


# Standard material values. King is 0 because you can't trade it;
# material balance with kings counted is meaningless.
_STD_VALUES: dict[str, int] = {
    "P": 1,
    "N": 3,
    "B": 3,
    "R": 5,
    "Q": 9,
    "K": 0,
}
_CUSTOM_FALLBACK = 6


def piece_value(type_id: str, piece_defs: dict[str, PieceDefinition]) -> int:
    """Material value for one piece type. Consults the definition's
    explicit .value first, then the standard table, then the fallback."""
    pdef = piece_defs.get(type_id)
    if pdef is not None and pdef.value is not None:
        return pdef.value
    if type_id in _STD_VALUES:
        return _STD_VALUES[type_id]
    return _CUSTOM_FALLBACK


def material_balance(
    state: GameState,
    piece_defs: dict[str, PieceDefinition],
) -> tuple[int, dict[str, int]]:
    """Static eval of one position.

    Returns (total, per_piece_breakdown) where total is from white's
    POV (positive = white ahead) and per_piece_breakdown is
    {type_id: net_count} — positive means white has more of that type.

    The breakdown is what makes EvalChart's tooltips useful: "+3 because
    white is up a knight" rather than a bare number.
    """
    total = 0
    breakdown: dict[str, int] = {}
    for piece in state.pieces.values():
        v = piece_value(piece.type_id, piece_defs)
        sign = 1 if piece.color is Color.WHITE else -1
        total += sign * v
        breakdown[piece.type_id] = breakdown.get(piece.type_id, 0) + sign
    return total, breakdown


@dataclass
class EvalEntry:
    """One row of the material-over-time curve. One per ply."""
    ply: int
    uci: str | None             # move that LED to this position; None at ply 0
    material: int
    per_piece: dict[str, int] = field(default_factory=dict)
    in_check: bool = False
    game_over: GameOverReason | None = None

    def model_dump(self) -> dict:
        """Flat dict for JSON serialization (RQ job results)."""
        return {
            "ply": self.ply,
            "uci": self.uci,
            "material": self.material,
            "perPiece": dict(self.per_piece),
            "inCheck": self.in_check,
            "gameOver": self.game_over,
        }


def evaluate_history(loaded: LoadedGame) -> list[EvalEntry]:
    """Material curve for an entire game.

    Walks from the starting position, replays each move, evaluates
    after each ply. Returns N+1 entries for N moves (ply 0 is the
    starting position).

    Why it takes LoadedGame and not just the move log: it needs
    loaded.ruleset for is_in_check/game_over, loaded.piece_defs for
    custom piece values, and loaded.record.start to know where to
    begin. A future engine swap also wants loaded.topology for
    positional scoring (knight mobility on a torus is very different
    from flat).

    We DON'T reuse loaded.state — that's the FINAL position, and we
    need to walk the whole history. We rebuild from start and replay.
    """
    topology = loaded.topology
    piece_defs = loaded.piece_defs
    ruleset = loaded.ruleset

    # Re-walk from the start. loaded.move_log has the same info but
    # starting fresh is simpler than trying to reverse-engineer the
    # intermediate states from captures.
    state = state_from_position(topology, loaded.record.start)

    def entry(ply: int, uci: str | None, s: GameState) -> EvalEntry:
        mat, breakdown = material_balance(s, piece_defs)
        return EvalEntry(
            ply=ply,
            uci=uci,
            material=mat,
            per_piece=breakdown,
            in_check=ruleset.is_in_check(s),
            game_over=ruleset.game_over(s),
        )

    out = [entry(0, None, state)]
    for i, uci in enumerate(loaded.record.moves, start=1):
        from .notation import parse_uci
        origin, dest, promo = parse_uci(uci, topology.nf, topology.nr)
        state, _ = apply_move(state, origin, dest, promo)
        out.append(entry(i, uci, state))

    return out
