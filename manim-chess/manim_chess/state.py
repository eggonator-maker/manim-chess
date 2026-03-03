"""
Minimal, topology-agnostic game state.

Deliberately *tiny* — we only track what the visualiser needs:

    * which piece (if any) occupies each square,
    * whose turn it is,
    * a move history for undo / :meth:`GameScene.step_to`.

Real-chess subtleties (en-passant, castling rights, 50-move rule, …) are
intentionally ignored for the MVP: those rules are 8×8-specific and would
have to be generalised per-topology anyway.  If you need them, plug in
``bulletchess.Board`` for flat 8×8 play — it exposes the same ``apply`` /
``undo`` / ``legal_moves`` surface.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Dict, List, Optional

from .topology import BoardTopology, Square


# ---------------------------------------------------------------------------
#   Pieces
# ---------------------------------------------------------------------------

class Color(Enum):
    WHITE = 0
    BLACK = 1

    @property
    def other(self) -> "Color":
        return Color.BLACK if self is Color.WHITE else Color.WHITE

    def __str__(self) -> str:
        return self.name.lower()


class PieceType(Enum):
    PAWN   = "P"
    KNIGHT = "N"
    BISHOP = "B"
    ROOK   = "R"
    QUEEN  = "Q"
    KING   = "K"

    @property
    def glyph(self) -> tuple[str, str]:
        """Return (white_unicode, black_unicode) chess symbols."""
        return _GLYPHS[self]


_GLYPHS: dict[PieceType, tuple[str, str]] = {
    PieceType.KING:   ("♔", "♚"),
    PieceType.QUEEN:  ("♕", "♛"),
    PieceType.ROOK:   ("♖", "♜"),
    PieceType.BISHOP: ("♗", "♝"),
    PieceType.KNIGHT: ("♘", "♞"),
    PieceType.PAWN:   ("♙", "♟"),
}


@dataclass(frozen=True)
class Piece:
    color: Color
    ptype: PieceType

    @property
    def glyph(self) -> str:
        w, b = self.ptype.glyph
        return w if self.color is Color.WHITE else b

    def __str__(self) -> str:
        s = self.ptype.value
        return s.upper() if self.color is Color.WHITE else s.lower()


# ---------------------------------------------------------------------------
#   Game state
# ---------------------------------------------------------------------------

@dataclass
class _UndoRecord:
    """Everything needed to reverse one ply."""
    origin: Square
    destination: Square
    moved: Piece
    captured: Optional[Piece]
    promoted_from: Optional[PieceType]   # set if this move was a promotion
    castle_rook: Optional[tuple[Square, Square]] = None  # (rook_from, rook_to)


class GameState:
    """
    Pure-Python board state that works on *any* :class:`BoardTopology`.

    The state is a simple ``dict[Square, Piece]`` — sparse, easy to
    inspect, and trivially supports boards of arbitrary size ``n``.
    """

    def __init__(self, topology: BoardTopology, *, populate: bool = True):
        self.topology = topology
        self.pieces: Dict[Square, Piece] = {}
        self.turn: Color = Color.WHITE
        self._history: List[_UndoRecord] = []
        self._kings_moved: set[Color] = set()   # crude castling gate
        if populate:
            self._place_standard_army()

    # ---------------------------------------------------------------- queries

    def at(self, sq: Square) -> Optional[Piece]:
        return self.pieces.get(sq)

    def find(self, color: Color, ptype: PieceType) -> list[Square]:
        return [sq for sq, p in self.pieces.items()
                if p.color is color and p.ptype is ptype]

    def copy(self) -> "GameState":
        gs = GameState.__new__(GameState)
        gs.topology = self.topology
        gs.pieces   = dict(self.pieces)
        gs.turn     = self.turn
        gs._history = list(self._history)
        gs._kings_moved = set(self._kings_moved)
        return gs

    # --------------------------------------------------------------- mutation

    def apply(self, origin: Square, destination: Square,
              promotion: Optional[PieceType] = None) -> _UndoRecord:
        """
        Play a half-move.  Caller is responsible for legality.

        Returns the undo record (also stored internally).
        """
        moved = self.pieces.pop(origin)
        captured = self.pieces.get(destination)
        promoted_from: Optional[PieceType] = None

        placed = moved
        if promotion is not None:
            promoted_from = moved.ptype
            placed = Piece(moved.color, promotion)

        self.pieces[destination] = placed

        # crude castling: if the king moved two files, shuffle the rook too
        castle_rook: Optional[tuple[Square, Square]] = None
        if moved.ptype is PieceType.KING and abs(destination[0] - origin[0]) == 2:
            n = self.topology.n
            rank = origin[1]
            if destination[0] > origin[0]:        # king-side
                rook_from, rook_to = (n - 1, rank), (destination[0] - 1, rank)
            else:                                 # queen-side
                rook_from, rook_to = (0, rank), (destination[0] + 1, rank)
            if rook_from in self.pieces:
                self.pieces[rook_to] = self.pieces.pop(rook_from)
                castle_rook = (rook_from, rook_to)

        if moved.ptype is PieceType.KING:
            self._kings_moved.add(moved.color)

        rec = _UndoRecord(origin, destination, moved, captured,
                          promoted_from, castle_rook)
        self._history.append(rec)
        self.turn = self.turn.other
        return rec

    def undo(self) -> None:
        """Revert the most recent :meth:`apply`."""
        rec = self._history.pop()
        # undo rook shuffle first
        if rec.castle_rook is not None:
            rf, rt = rec.castle_rook
            self.pieces[rf] = self.pieces.pop(rt)
        del self.pieces[rec.destination]
        self.pieces[rec.origin] = rec.moved
        if rec.captured is not None:
            self.pieces[rec.destination] = rec.captured
        self.turn = self.turn.other

    # --------------------------------------------------------------- setup

    def _place_standard_army(self) -> None:
        """
        Drop a standard army onto a board of *any* size ``n ≥ 4``.

        * Back ranks sit at ``rank = 0`` (white) and ``rank = n - 1`` (black).
        * Pawn ranks sit one rank inward.
        * If ``n < 8`` the back-rank piece list is truncated; if ``n > 8``
          the extra files are padded with knights (a reasonable default
          for exotic-topology demos).
        """
        n = self.topology.n
        back = [PieceType.ROOK, PieceType.KNIGHT, PieceType.BISHOP,
                PieceType.QUEEN, PieceType.KING, PieceType.BISHOP,
                PieceType.KNIGHT, PieceType.ROOK]
        # stretch / shrink to n files
        if n < len(back):
            back = back[: n]
        else:
            back = back + [PieceType.KNIGHT] * (n - len(back))

        def drop(color: Color, back_rank: int, pawn_rank: int) -> None:
            for f, pt in enumerate(back):
                self.pieces[(f, back_rank)] = Piece(color, pt)
            for f in range(n):
                self.pieces[(f, pawn_rank)] = Piece(color, PieceType.PAWN)

        drop(Color.WHITE, 0, 1)
        drop(Color.BLACK, n - 1, n - 2)
