"""
Piece movement rules that work on **any** :class:`~.topology.BoardTopology`.

The trick that makes this small: every rule is expressed in terms of
:meth:`BoardTopology.step` and :meth:`BoardTopology.ray`, so wrapping
(or the lack of it) is handled entirely by the topology object.

The public interface is a single :class:`RuleSet` object.  You can:

    * subclass it to tweak movement generators,
    * pass per-piece ``max_range`` overrides (e.g. bishops limited to 4
      steps on a torus),
    * or drop pieces from the game entirely via ``disabled=…``.

Example — torus chess where bishops can only slide 3 squares::

    topo  = TorusTopology(8)
    rules = RuleSet(max_range={PieceType.BISHOP: 3})
    state = GameState(topo)
    for mv in rules.legal_moves(state):
        ...
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Dict, Iterator, Optional

from .state    import Color, GameState, Piece, PieceType
from .topology import BoardTopology, Square


# ---------------------------------------------------------------------------
#   Candidate move
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Candidate:
    """
    A single generated move.  The public :meth:`RuleSet.legal_moves` /
    :meth:`RuleSet.moves_from` entrypoints return **strictly legal**
    candidates (king-safety enforced); the ``_pseudo_*`` helpers return
    mechanically-reachable candidates without check filtering.
    """
    origin: Square
    destination: Square
    piece: Piece
    capture: Optional[Piece]
    promotion: Optional[PieceType] = None


# ---------------------------------------------------------------------------
#   Rule set
# ---------------------------------------------------------------------------

MoveGen = Callable[["RuleSet", GameState, Square, Piece], Iterator[Candidate]]


class RuleSet:
    """
    Collection of per-piece movement generators.

    Parameters
    ----------
    max_range:
        Optional ``{PieceType: int}`` mapping.  Limits how far *sliding*
        pieces (B, R, Q) may travel in one move.  Useful on periodic
        topologies where unlimited sliders could loop the whole board.
        ``None`` → use topology default (``n - 1``).
    disabled:
        Piece types whose move generator is suppressed (they stay on the
        board but can never move — handy for demos).

    Extension
    ---------
    To redefine how a single piece moves, override the corresponding
    ``_gen_xxx`` method.  Each generator receives ``(state, sq, piece)``
    and yields :class:`Candidate` objects.  You may call the helpers
    :meth:`_slide` and :meth:`_hop` to reuse the built-in machinery.
    """

    def __init__(self,
                 max_range: Optional[Dict[PieceType, int]] = None,
                 disabled: frozenset[PieceType] = frozenset()):
        self.max_range = max_range or {}
        self.disabled  = disabled
        self._generators: Dict[PieceType, MoveGen] = {
            PieceType.PAWN:   RuleSet._gen_pawn,
            PieceType.KNIGHT: RuleSet._gen_knight,
            PieceType.BISHOP: RuleSet._gen_bishop,
            PieceType.ROOK:   RuleSet._gen_rook,
            PieceType.QUEEN:  RuleSet._gen_queen,
            PieceType.KING:   RuleSet._gen_king,
        }

    # ------------------------------------------------------------------ API

    def moves_from(self, state: GameState, sq: Square) -> list[Candidate]:
        """
        All **strictly legal** moves for the piece on ``sq`` (empty if
        the square is vacant or holds an enemy piece).

        A move is strictly legal iff it's mechanically reachable *and*
        playing it does not leave (or put) the mover's own king in
        check.  This is the filter that makes pins, check-evasion, and
        checkmate work.
        """
        piece = state.at(sq)
        if piece is None or piece.color is not state.turn:
            return []
        # Materialise *then* filter — ``_leaves_in_check`` mutates
        # ``state.pieces`` (apply → probe → undo) which would corrupt
        # a live iterator over the same dict.
        pseudo = list(self._pseudo_from(state, sq, piece))
        return [c for c in pseudo if not self._leaves_in_check(state, c)]

    def legal_moves(self, state: GameState) -> list[Candidate]:
        """All **strictly legal** moves for the side to move."""
        pseudo = list(self._pseudo_all(state, state.turn))
        return [c for c in pseudo if not self._leaves_in_check(state, c)]

    def is_in_check(self, state: GameState,
                    color: Optional[Color] = None) -> bool:
        """
        Whether ``color``'s king (default: side-to-move) is currently
        under attack.

        Topology-agnostic: attack is defined purely via the pseudo-legal
        move generators, so a bishop wrapping around a cylinder delivers
        check exactly when it would mechanically reach the king square.
        """
        if color is None:
            color = state.turn
        king = self._find_king(state, color)
        if king is None:
            return False        # no king on board → can't be in check
        return self._attacks(state, color.other, king)

    def game_over(self, state: GameState) -> Optional[str]:
        """
        Return the terminal-position reason, or ``None`` if play continues.

        ==============  =====================================
        ``"checkmate"`` side-to-move is in check & has no moves
        ``"stalemate"`` side-to-move has no moves (not in check)
        ``None``        game continues
        ==============  =====================================
        """
        if self.legal_moves(state):
            return None
        return "checkmate" if self.is_in_check(state) else "stalemate"

    # ====================================================== pseudo-legal gen

    def _pseudo_from(self, state: GameState, sq: Square, piece: Piece
                     ) -> Iterator[Candidate]:
        """Mechanically-reachable moves for one piece (no check filter)."""
        if piece.ptype in self.disabled:
            return iter(())
        return self._generators[piece.ptype](self, state, sq, piece)

    def _pseudo_all(self, state: GameState, color: Color
                    ) -> Iterator[Candidate]:
        """All mechanically-reachable moves for pieces of ``color``."""
        # Snapshot the piece roster before iterating — callers may
        # mutate ``state.pieces`` between yields (e.g. legality filter).
        roster = [(sq, p) for sq, p in state.pieces.items()
                  if p.color is color]
        for sq, piece in roster:
            yield from self._pseudo_from(state, sq, piece)

    # =========================================================== king safety

    @staticmethod
    def _find_king(state: GameState, color: Color) -> Optional[Square]:
        for sq, p in state.pieces.items():
            if p.color is color and p.ptype is PieceType.KING:
                return sq
        return None

    def _attacks(self, state: GameState, by: Color, target: Square) -> bool:
        """Does any piece of colour ``by`` pseudo-legally reach ``target``?"""
        for c in self._pseudo_all(state, by):
            if c.destination == target:
                return True
        return False

    def _leaves_in_check(self, state: GameState, c: Candidate) -> bool:
        """
        Would playing ``c`` leave the mover's own king in check?

        We play the move on the real state, probe for check, then undo.
        :meth:`GameState.undo` restores pieces/turn exactly, so the
        caller sees an unchanged ``state`` afterward.
        """
        mover = c.piece.color
        state.apply(c.origin, c.destination, c.promotion)
        try:
            # No king → can't be in check (relevant for exotic setups).
            king = self._find_king(state, mover)
            if king is None:
                return False
            return self._attacks(state, mover.other, king)
        finally:
            state.undo()

    # =============================================================== helpers

    def _slide(self, state: GameState, sq: Square, piece: Piece,
               directions: list[tuple[int, int]]
               ) -> Iterator[Candidate]:
        """Yield sliding moves (stop on first blocker, capture if enemy)."""
        topo = state.topology
        limit = self.max_range.get(piece.ptype)
        for df, dr in directions:
            for dst in topo.ray(sq, df, dr, max_steps=limit):
                occ = state.at(dst)
                if occ is None:
                    yield Candidate(sq, dst, piece, None)
                else:
                    if occ.color is not piece.color:
                        yield Candidate(sq, dst, piece, occ)
                    break

    def _hop(self, state: GameState, sq: Square, piece: Piece,
             deltas: list[tuple[int, int]]
             ) -> Iterator[Candidate]:
        """Yield fixed-offset hops (knight, king)."""
        topo = state.topology
        for df, dr in deltas:
            dst = topo.step(sq, df, dr)
            if dst is None:
                continue
            occ = state.at(dst)
            if occ is None:
                yield Candidate(sq, dst, piece, None)
            elif occ.color is not piece.color:
                yield Candidate(sq, dst, piece, occ)

    # ============================================================ generators

    _ORTHO   = [(1, 0), (-1, 0), (0, 1), (0, -1)]
    _DIAG    = [(1, 1), (1, -1), (-1, 1), (-1, -1)]
    _KNIGHT  = [(1, 2), (2, 1), (2, -1), (1, -2),
                (-1, -2), (-2, -1), (-2, 1), (-1, 2)]
    _KING    = _ORTHO + _DIAG

    # ---- bishop / rook / queen -------------------------------------------

    def _gen_bishop(self, state: GameState, sq: Square, piece: Piece
                    ) -> Iterator[Candidate]:
        return self._slide(state, sq, piece, self._DIAG)

    def _gen_rook(self, state: GameState, sq: Square, piece: Piece
                  ) -> Iterator[Candidate]:
        return self._slide(state, sq, piece, self._ORTHO)

    def _gen_queen(self, state: GameState, sq: Square, piece: Piece
                   ) -> Iterator[Candidate]:
        return self._slide(state, sq, piece, self._ORTHO + self._DIAG)

    # ---- knight / king ----------------------------------------------------

    def _gen_knight(self, state: GameState, sq: Square, piece: Piece
                    ) -> Iterator[Candidate]:
        return self._hop(state, sq, piece, self._KNIGHT)

    def _gen_king(self, state: GameState, sq: Square, piece: Piece
                  ) -> Iterator[Candidate]:
        return self._hop(state, sq, piece, self._KING)

    # ---- pawn -------------------------------------------------------------

    def _gen_pawn(self, state: GameState, sq: Square, piece: Piece
                  ) -> Iterator[Candidate]:
        """
        Pawns are the only directional piece.  "Forward" is +rank for
        white, −rank for black.  Topologies whose rank axis wraps (torus!)
        still work because :meth:`BoardTopology.step` handles it — but
        note that a pawn on a torus *never reaches a last rank*, so no
        promotions occur there.  That's mathematically correct: the torus
        has no boundary.
        """
        topo = state.topology
        direction = 1 if piece.color is Color.WHITE else -1
        start_rank = 1 if piece.color is Color.WHITE else topo.n - 2
        promo_rank = topo.n - 1 if piece.color is Color.WHITE else 0

        def maybe_promote(dst: Square, cap: Optional[Piece]
                          ) -> Iterator[Candidate]:
            if dst[1] == promo_rank and not topo._periodic[1]:
                for pt in (PieceType.QUEEN, PieceType.ROOK,
                           PieceType.BISHOP, PieceType.KNIGHT):
                    yield Candidate(sq, dst, piece, cap, promotion=pt)
            else:
                yield Candidate(sq, dst, piece, cap)

        # --- single push
        one = topo.step(sq, 0, direction)
        if one is not None and state.at(one) is None:
            yield from maybe_promote(one, None)
            # --- double push
            if sq[1] == start_rank:
                two = topo.step(one, 0, direction)
                if two is not None and state.at(two) is None:
                    yield Candidate(sq, two, piece, None)

        # --- captures
        for df in (-1, 1):
            cap_sq = topo.step(sq, df, direction)
            if cap_sq is None:
                continue
            tgt = state.at(cap_sq)
            if tgt is not None and tgt.color is not piece.color:
                yield from maybe_promote(cap_sq, tgt)
