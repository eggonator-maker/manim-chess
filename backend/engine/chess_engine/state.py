"""
Immutable game state + pure-functional apply/undo.

Port of web/src/engine/state.ts. The key design choice — state is
a frozen dataclass, apply_move returns a NEW state — matters for the
bot: greedy search builds a tree of hypothetical positions by calling
apply_move() without ever mutating the root. No "forgot to undo" bugs,
no defensive copies.

Storage is a plain dict[Square, Piece]. Tuples are hashable in Python
so we don't need the TS `sqKey` workaround.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping

from .notation import move_to_uci
from .schemas import Color, Piece, PlayedMove, PositionDefinition, Square
from .topology import BoardTopology

# Standard six — piece ids matching PGN letters.
STD_PAWN = "P"
STD_KNIGHT = "N"
STD_BISHOP = "B"
STD_ROOK = "R"
STD_QUEEN = "Q"
STD_KING = "K"


@dataclass(frozen=True)
class GameState:
    """One position. Immutable. Held by reference, never mutated."""
    topology: BoardTopology
    pieces: Mapping[Square, Piece]
    turn: Color

    def piece_at(self, sq: Square) -> Piece | None:
        return self.pieces.get(sq)


# ---------------------------------------------------------------------------
#  Construction
# ---------------------------------------------------------------------------

def empty_state(topology: BoardTopology, turn: Color = Color.WHITE) -> GameState:
    return GameState(topology=topology, pieces={}, turn=turn)


def state_from_position(
    topology: BoardTopology, pos: PositionDefinition
) -> GameState:
    """Hydrate a state from a PositionDefinition (the JSON form)."""
    pieces: dict[Square, Piece] = {}
    for pl in pos.placements:
        color = Color.WHITE if pl.color == "white" else Color.BLACK
        # Default facings: white forward = +rank, black forward = -rank.
        # Explicit facings override (needed for Möbius in the future).
        if pl.facing is not None:
            facing = pl.facing
        else:
            facing = (0, 1) if color is Color.WHITE else (0, -1)
        pieces[tuple(pl.square)] = Piece(
            color=color,
            type_id=pl.piece_type_id,
            facing=facing,
            has_moved=bool(pl.has_moved),
        )
    turn = Color.WHITE if pos.turn == "white" else Color.BLACK
    return GameState(topology=topology, pieces=pieces, turn=turn)


def state_to_position(state: GameState) -> PositionDefinition:
    """Inverse: dump a state back to PositionDefinition for export."""
    placements = []
    for sq, p in state.pieces.items():
        placements.append({
            "square": list(sq),
            "pieceTypeId": p.type_id,
            "color": "white" if p.color is Color.WHITE else "black",
            "facing": list(p.facing),
            "hasMoved": p.has_moved,
        })
    return PositionDefinition.model_validate({
        "turn": "white" if state.turn is Color.WHITE else "black",
        "placements": placements,
    })


def standard_start_position(
    nf: int, nr: int | None = None, *, inset: int = 0
) -> PositionDefinition:
    """Standard chess army, stretched to nf×nr.

    nf controls back-rank width: <8 truncates the standard back rank,
    >8 pads with extra knights. nr controls where black sits. A 6×12
    board has six pieces on rank 0, six on rank 11, eight empty ranks
    between the pawn lines.

    `inset` shifts both armies toward the centre by that many ranks.
    On a torus, rank 0 and rank nr−1 are ADJACENT through the wrap —
    so the default inset=0 position has both back ranks one step apart
    through the seam (e1 and e8 are mutually attacking kings). A torus
    board should use inset≥1 so there's empty space on the wrap side
    too. Flat and cylinder don't need this; rank axis doesn't wrap.
    """
    if nr is None:
        nr = nf
    back = [STD_ROOK, STD_KNIGHT, STD_BISHOP, STD_QUEEN,
            STD_KING, STD_BISHOP, STD_KNIGHT, STD_ROOK]
    if nf < len(back):
        back = back[:nf]
    else:
        while len(back) < nf:
            back.append(STD_KNIGHT)

    placements = []
    def drop(color: str, back_rank: int, pawn_rank: int) -> None:
        for f in range(nf):
            placements.append({"square": [f, back_rank], "pieceTypeId": back[f], "color": color})
            placements.append({"square": [f, pawn_rank], "pieceTypeId": STD_PAWN, "color": color})

    drop("white", inset, inset + 1)
    drop("black", nr - 1 - inset, nr - 2 - inset)
    return PositionDefinition.model_validate({"turn": "white", "placements": placements})


# ---------------------------------------------------------------------------
#  Mutation (pure)
# ---------------------------------------------------------------------------

def apply_move(
    state: GameState,
    origin: Square,
    destination: Square,
    promotion: str | None = None,
) -> tuple[GameState, PlayedMove]:
    """Play one half-move. Caller is responsible for legality.

    Returns (next_state, undo_record). The undo record stores the
    PRE-MOVE piece verbatim so undo can restore has_moved=False and
    un-promote.
    """
    moved = state.pieces.get(origin)
    if moved is None:
        raise ValueError(f"apply_move: no piece at {origin}")
    captured = state.pieces.get(destination)

    placed = Piece(
        color=moved.color,
        type_id=promotion if promotion else moved.type_id,
        facing=moved.facing,
        has_moved=True,
    )

    next_pieces = dict(state.pieces)
    del next_pieces[origin]
    next_pieces[destination] = placed

    played = PlayedMove(
        origin=origin,
        destination=destination,
        moved=moved,
        captured=captured,
        promoted_from=moved.type_id if promotion else None,
        uci=move_to_uci(origin, destination, promotion),
    )

    next_state = GameState(
        topology=state.topology,
        pieces=next_pieces,
        turn=state.turn.other(),
    )
    return next_state, played


def undo_move(state: GameState, played: PlayedMove) -> GameState:
    """Inverse of apply_move. Restores the piece exactly as it was
    (including has_moved=False if that was the first time it moved)."""
    next_pieces = dict(state.pieces)
    next_pieces.pop(tuple(played.destination), None)
    next_pieces[tuple(played.origin)] = played.moved
    if played.captured is not None:
        next_pieces[tuple(played.destination)] = played.captured
    return GameState(
        topology=state.topology,
        pieces=next_pieces,
        turn=state.turn.other(),
    )
