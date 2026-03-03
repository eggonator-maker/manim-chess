"""
:class:`GameScene` — a ready-made :class:`~manimlib.ThreeDScene` for
playing back a chess game on any topology.

Typical use in a scene file::

    from manim_chess import GameScene, FlatTopology

    class MyReplay(GameScene):
        topology_cls = FlatTopology
        csv_path     = "manim/games.csv"
        csv_row      = 2           # which game from the CSV
        move_speed   = 0.4         # seconds per ply

        def construct(self):
            self.setup_board()
            self.play_game()       # runs the whole game

Run::

    manimgl scenes.py MyReplay -os

(``-s`` skips the animations and dumps the final still; drop it for
a full video render.)

All four verbs from the brief live here:

    * :meth:`load_pgn`       — parse + validate SAN against current position,
    * :meth:`play_game`      — animate every ply with configurable speed,
    * :meth:`step_to`        — jump (no animation) to an arbitrary ply,
    * :meth:`highlight_legal`— overlay legal-move markers for a square.
"""

from __future__ import annotations

from pathlib import Path
from typing import Iterable, Optional, Type

from manimlib import FadeIn, ThreeDScene

from .board    import ChessBoard
from .notation import Move, load_csv_game, load_game_log, parse_move_list
from .rules    import RuleSet
from .state    import GameState
from .topology import BoardTopology, FlatTopology


class GameScene(ThreeDScene):
    """
    Subclass and set class attributes, then call :meth:`setup_board`
    inside ``construct``.  Everything else is optional.
    """

    # --- configuration knobs (override in subclasses) ------------------

    #: which topology to render on (class, not instance — ``n`` is separate)
    topology_cls: Type[BoardTopology] = FlatTopology
    #: board size
    n: int = 8
    #: ruleset used for legality + highlighting
    rules: RuleSet = RuleSet()
    #: seconds per half-move during :meth:`play_game`
    move_speed: float = 0.6
    #: optional CSV of games (format: games.csv from the repo)
    csv_path: Optional[str] = None
    #: which row of the CSV to load
    csv_row: int = 0
    #: pre-loaded SAN tokens (overrides CSV if set)
    san_tokens: Optional[list[str]] = None
    #: optional UCI-format game log as written by :meth:`InteractiveChess.save_log`
    #: — takes precedence over ``san_tokens`` / ``csv_path``.
    log_path: Optional[str] = None

    # --- camera default for 3-D topologies -----------------------------
    default_frame_orientation = (-20, 60)

    # ===================================================================

    def setup_board(self, *, fade_in: bool = True) -> ChessBoard:
        """
        Construct the board, load any configured game, and (optionally)
        :class:`~manimlib.FadeIn` it.

        Must be called at the top of ``construct``.
        """
        self.topology = self.topology_cls(self.n)
        self.game_state = GameState(self.topology)
        self.board = ChessBoard(self.topology, self.game_state)

        self._moves: list[Move] = []
        self._ply = 0

        # ingest moves — log file (UCI) wins, then SAN tokens, then CSV.
        if self.log_path is not None:
            self._moves = load_game_log(Path(self.log_path), self.topology.n)
        else:
            tokens = self.san_tokens
            if tokens is None and self.csv_path is not None:
                tokens = load_csv_game(Path(self.csv_path), self.csv_row)
            if tokens:
                self.load_pgn(tokens)

        if fade_in:
            self.play(FadeIn(self.board))
        else:
            self.add(self.board)
        return self.board

    # ------------------------------------------------------------------ load

    def load_pgn(self, san_tokens: Iterable[str]) -> list[Move]:
        """
        Parse and validate a SAN token sequence.

        The move list is stored for later replay via :meth:`play_game`
        or :meth:`step_to`.  The board state is rewound to the start
        position afterwards, so you can call this before showing the
        board.

        Raises
        ------
        :class:`~.notation.SanError`
            If any token is illegal in context.
        """
        scratch = self.game_state.copy()
        self._moves = parse_move_list(san_tokens, scratch, self.rules)
        # scratch was mutated by parse_move_list — we don't keep it.
        self._ply = 0
        return self._moves

    # ------------------------------------------------------------------ play

    def play_game(self, *, speed: float | None = None,
                  start: int = 0, end: int | None = None) -> None:
        """
        Animate plies ``start .. end`` (Python slice semantics).

        ``speed`` overrides :attr:`move_speed` for this call only.
        """
        if end is None:
            end = len(self._moves)
        self.step_to(start)
        rt = speed if speed is not None else self.move_speed
        for mv in self._moves[start:end]:
            anims = self.board.move_piece(
                mv.origin, mv.destination, run_time=rt
            )
            self.play(*anims)
            self._ply += 1

    def play_next(self, *, speed: float | None = None) -> Optional[Move]:
        """Animate a single ply; returns the Move, or ``None`` if game over."""
        if self._ply >= len(self._moves):
            return None
        mv = self._moves[self._ply]
        rt = speed if speed is not None else self.move_speed
        self.play(*self.board.move_piece(mv.origin, mv.destination, run_time=rt))
        self._ply += 1
        return mv

    # ------------------------------------------------------------------ jump

    def step_to(self, ply: int) -> None:
        """
        Jump (without animation) to position after ``ply`` half-moves.

        Works both forward and backward.  Rebuilds the board's piece
        glyphs from scratch — cheap enough for an 8×8 board and avoids
        any bookkeeping headaches.
        """
        if ply < 0 or ply > len(self._moves):
            raise IndexError(f"ply {ply} out of range 0..{len(self._moves)}")

        # rebuild logical state
        self.game_state = GameState(self.topology)
        for mv in self._moves[:ply]:
            self.game_state.apply(mv.origin, mv.destination, mv.promotion)

        # rebuild visual
        self.remove(self.board)
        self.board = ChessBoard(self.topology, self.game_state)
        self.add(self.board)
        self._ply = ply

    # ------------------------------------------------------------ highlight

    def highlight_legal(self, origin) -> None:
        """
        Overlay markers for every legal move from ``origin``.

        Accepts either a ``(file, rank)`` tuple or an algebraic square
        name like ``"e2"``.

        The overlay persists until the next :meth:`step_to` or
        :meth:`highlight_legal` call.
        """
        if isinstance(origin, str):
            from .notation import parse_square
            origin = parse_square(origin, self.topology.n)
        marks = self.board.highlight_legal(origin, self.rules)
        if len(marks) > 0:
            self.play(FadeIn(marks, run_time=0.3))
