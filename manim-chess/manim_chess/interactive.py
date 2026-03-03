"""
Interactive click-to-play chess on any topology.

Launch live (no ``-s``, no ``-w``) so the window stays open::

    .venv/bin/manimgl scenes.py PlayCylinder

Controls
--------
* **Left click**  — select one of your pieces → legal moves light up.
                    Click a highlighted square to move there.
                    Click anywhere else to cancel.
* **Scroll**      — zoom.
* **d + move**    — orbit the camera (manimgl built-in).
* **f + move**    — pan the camera.
* **r**           — reset camera.
* **Escape**      — deselect.
* **u**           — undo last move.
* **n**           — new game (reset position).

Why ray-casting
---------------
manimgl hands event handlers a world-space point on the camera's view
plane.  On a **flat** board that's enough: the tile under the cursor is
simply the nearest tile centre to ``point``.  On a **cylinder** or
**torus** there are tiles on both the front *and* back of the surface;
we must cast a ray from the camera through the click point and pick the
nearest *front-facing* tile along that ray.  The helper
:meth:`InteractiveChess._pick_tile` does exactly that in ~20 lines of
NumPy.
"""

from __future__ import annotations

import random
import time
from pathlib import Path
from typing import Dict, FrozenSet, Optional, Type

import numpy as np
from manimlib import (
    BLUE,
    Dot,
    FadeIn,
    Text,
    ThreeDScene,
    UP,
    VGroup,
)
from manimlib.utils.space_ops import z_to_vector

from .board    import ChessBoard
from .notation import move_to_uci, save_game_log
from .rules    import Candidate, RuleSet
from .state    import Color, GameState, PieceType
from .topology import BoardTopology, FlatTopology, Square


# ---------------------------------------------------------------------------
#   pyglet key codes we care about (avoid importing pyglet at module level
#   so the logic-layer tests that never touch manim keep working)
# ---------------------------------------------------------------------------
_ESC   = 0xFF1B     # pyglet.window.key.ESCAPE
_SPACE = ord(" ")
_LOW_U = ord("u")
_LOW_N = ord("n")
_LOW_S = ord("s")


class InteractiveChess(ThreeDScene):
    """
    Live, two-player chess.  Subclass and set :attr:`topology_cls` (and
    optionally :attr:`rules` / :attr:`default_frame_orientation`) to get
    a playable board on any surface.

    The scene is deliberately self-contained — no :class:`GameScene`
    inheritance — so you can drop it into ``scenes.py`` with three lines::

        class PlayTorus(InteractiveChess):
            topology_cls = TorusTopology
            default_frame_orientation = (-35, 60)
    """

    # ---- overridable class-level config --------------------------------
    topology_cls: Type[BoardTopology] = FlatTopology
    n: int = 8
    rules: RuleSet = RuleSet()
    board_scale: float = 0.7
    move_speed: float = 0.6

    #: Sides the built-in random engine plays.  Empty → two humans.
    #: ``{Color.BLACK}`` → human (white) vs engine.
    #: ``{Color.WHITE, Color.BLACK}`` → engine-vs-engine; press **space**
    #: to step one ply (or it would run forever).
    engine_plays: FrozenSet[Color] = frozenset()

    #: When the engine faces a choice between captures and quiet moves,
    #: probability of picking a capture.  Keeps demo games lively.
    engine_prefers_captures: float = 0.4

    #: RNG seed for the engine.  ``None`` → system entropy (different
    #: game every launch); set a value for reproducible demos.
    engine_seed: Optional[int] = None

    #: Directory for game logs (both the manual ``s``-key snapshot and
    #: the per-game autosave file when :attr:`autosave_log` is on).
    log_dir: str = "."

    #: If true, the on-disk log is rewritten after *every* ply (and
    #: after undo), so the game is never lost if the window closes
    #: without pressing ``s``.  Each game — launch + each press of
    #: ``n`` — gets its own timestamped file in :attr:`log_dir`.
    #: Turn off if you're scripting many short games and don't want
    #: the file churn.
    autosave_log: bool = True

    # manimgl picks this up automatically for the initial camera pose
    default_frame_orientation = (0, 0)

    # Don't let plain click-drag pan the frame — we use left-click for
    # piece selection.  Camera orbit is still available via `d`+move.
    drag_to_pan = False

    # -------------------------------------------------------------------

    def construct(self):
        self.topology = self.topology_cls(self.n)
        self._rng = random.Random(self.engine_seed)
        self._open_game_log()
        self._build_board()
        self._build_hud()
        # If white is engine-controlled (and there's a human on black),
        # open with an engine ply so the human doesn't have to press
        # space first.  Engine-vs-engine waits for spacebar.
        self._maybe_auto_engine()
        # Returning from ``construct`` hands control to manimgl's
        # ``interact()`` loop — the window stays open and our
        # ``on_mouse_press`` / ``on_key_press`` overrides get called.

    # ------------------------------------------------------------- setup

    def initial_state(self) -> GameState:
        """
        Build the starting position.  Override for variant setups
        (e.g. torus chess needs armies offset inward so the back
        ranks aren't adjacent across the seam).
        """
        return GameState(self.topology)

    def _build_board(self, fresh_state: Optional[GameState] = None):
        """(Re)create the rendered board from scratch."""
        # remove any previous board (used by undo / new-game)
        old = getattr(self, "board", None)
        if old is not None:
            self.remove(old)

        state = fresh_state if fresh_state is not None else self.initial_state()
        self.board = ChessBoard(self.topology, state, scale=self.board_scale)
        self.play(FadeIn(self.board, run_time=0.4))

        # selection state machine
        self._selected: Optional[Square] = None
        self._legal_dests: Dict[Square, Candidate] = {}
        self._select_marker: Optional[VGroup] = None
        self._animating = False
        # (origin, dest, promotion) triples — kept for undo + game-log export
        self._move_log: list[tuple[Square, Square, Optional[PieceType]]] = []
        self._game_over: Optional[str] = None   # "checkmate" | "stalemate" | None

        # precompute tile centres & normals for fast picking
        self._refresh_pick_cache()

    def _refresh_pick_cache(self):
        """Snapshot tile centres *after* transforms for ray picking."""
        tiles = list(self.board.tile_map.items())
        self._pick_squares = [sq for sq, _ in tiles]
        self._pick_centres = np.stack([t.get_center() for _, t in tiles])

    def _build_hud(self):
        self._hud = Text("", font_size=24)
        self._hud.to_edge(UP)
        self._hud.fix_in_frame()
        self.add(self._hud)
        self._update_hud()

    def _update_hud(self, extra: str = ""):
        turn = self.board.state.turn
        if self._game_over:
            # terminal position: announce result, hint at undo/new/save
            if self._game_over == "checkmate":
                winner = turn.other        # the side *not* to move delivered mate
                msg = f"CHECKMATE — {winner} wins  ({len(self._move_log)} plies)"
            else:
                msg = f"STALEMATE — draw  ({len(self._move_log)} plies)"
            msg += "     [s: save log · u: undo · n: new]"
        else:
            arrow = "●" if turn is Color.WHITE else "○"
            check = " (in check!)" if self.rules.is_in_check(self.board.state) else ""
            if turn in self.engine_plays:
                msg = f"{arrow} {turn} (engine) thinking…{check}"
                hint = "space: step" if len(self.engine_plays) == 2 else ""
            else:
                msg = f"{arrow} {turn} to move{check}"
                hint = "click to move"
            if extra:
                msg += f"  —  {extra}"
            controls = "d+move: orbit · s: save · u: undo · n: new"
            if hint:
                controls = hint + " · " + controls
            msg += f"     [{controls}]"
        new = Text(msg, font_size=24)
        new.to_edge(UP)
        new.fix_in_frame()
        self.remove(self._hud)
        self._hud = new
        self.add(self._hud)

    # --------------------------------------------------------------- picking

    def _pick_tile(self, click_point: np.ndarray) -> Optional[Square]:
        """
        Ray-cast from the camera through ``click_point`` and return the
        nearest front-facing tile, or ``None`` if the click missed.

        ``click_point`` is the world-space point manimgl hands us — it
        lies on the camera's view plane, so together with the implied
        camera location it defines the pick ray.
        """
        cam = self.frame.get_implied_camera_location()
        ray = click_point - cam
        ray_sq = float(np.dot(ray, ray))
        if ray_sq < 1e-12:
            return None

        # vectors from camera to every tile centre
        rel = self._pick_centres - cam                          # (N, 3)

        # depth parameter along the ray (t > 0  ⇔  tile is in front)
        t = rel @ ray / ray_sq                                  # (N,)

        # perpendicular distance from ray to each centre
        proj = cam + np.outer(t, ray)                           # (N, 3)
        perp = np.linalg.norm(self._pick_centres - proj, axis=1)

        # pick radius scales with board scale so it stays ~½ tile.
        # We *don't* test normal facing because the sign of
        # ``square_normal`` isn't guaranteed across topologies — instead
        # we simply take the nearest tile along the ray, which on a
        # closed surface is automatically the front-facing one.
        radius = 0.45 * self.board_scale
        cand_mask = (t > 0) & (perp < radius)
        if not np.any(cand_mask):
            return None

        idx = np.argmin(np.where(cand_mask, t, np.inf))
        return self._pick_squares[idx]

    # ------------------------------------------------------------ selection

    def _select(self, sq: Square):
        """Mark ``sq`` as the move origin and show its legal destinations."""
        self._selected = sq
        cands = self.rules.moves_from(self.board.state, sq)
        self._legal_dests = {c.destination: c for c in cands}

        # overlay: legal-move dots/rings + a blue ring on the origin
        self.board.highlight_legal(sq, self.rules)

        centre = self.board.tile(sq).get_center()
        normal = self.topology.square_normal(sq)
        mark = Dot(point=centre, radius=0.32 * self.board_scale,
                   fill_opacity=0, stroke_color=BLUE, stroke_width=5)
        mark.apply_matrix(z_to_vector(normal))
        mark.move_to(centre + 0.035 * normal * self.board_scale)
        self._select_marker = VGroup(mark)
        self.add(self._select_marker)

        piece = self.board.state.pieces.get(sq)
        name = piece.ptype.name.title() if piece else "?"
        self._update_hud(f"{name} selected — {len(cands)} moves")

    def _deselect(self):
        self._selected = None
        self._legal_dests = {}
        if self._select_marker is not None:
            self.remove(self._select_marker)
            self._select_marker = None
        self.board.clear_highlights()
        self._update_hud()

    # -------------------------------------------------------------- moving

    def _execute_move(self, src: Square, dst: Square,
                      promotion: Optional[PieceType] = None):
        """Animate ``src → dst`` and advance game state."""
        self._animating = True
        try:
            self._deselect()
            anims = self.board.move_piece(src, dst, run_time=self.move_speed)
            self.play(*anims)
            self._move_log.append((src, dst, promotion))
            # Probe for checkmate/stalemate once per ply.  Has to happen
            # *after* board.move_piece (which calls state.apply).
            self._game_over = self.rules.game_over(self.board.state)
            self._autosave()
            self._update_hud()
        finally:
            self._animating = False

    # ------------------------------------------------------------- engine

    def _engine_pick(self) -> Optional[Candidate]:
        """
        Choose a move for the side-to-move.

        This is the *simplest possible engine*: uniform random over
        strictly-legal moves, with a configurable bias toward captures
        so demo games don't endlessly shuffle pawns.  Override to plug
        in something smarter (the return-a-:class:`Candidate` contract
        is all you need to keep).
        """
        candidates = self.rules.legal_moves(self.board.state)
        if not candidates:
            return None
        captures = [c for c in candidates if c.capture is not None]
        if captures and self._rng.random() < self.engine_prefers_captures:
            return self._rng.choice(captures)
        return self._rng.choice(candidates)

    def _engine_step(self):
        """Play one engine ply (no-op if engine has no legal moves)."""
        c = self._engine_pick()
        if c is None:
            # no legal moves — game_over was already set by the last
            # _execute_move, so just refresh the HUD
            self._update_hud()
            return
        self._execute_move(c.origin, c.destination, c.promotion)

    def _maybe_auto_engine(self):
        """
        If the *next* ply is engine-controlled **and** there's at least
        one human side, play it automatically.  Engine-vs-engine never
        auto-chains (spacebar steps instead) so the loop can't run away.
        """
        all_engine = Color.WHITE in self.engine_plays and \
                     Color.BLACK in self.engine_plays
        if all_engine or self._game_over:
            return
        if self.board.state.turn in self.engine_plays:
            self._engine_step()

    # ------------------------------------------------------------- logging

    def _open_game_log(self):
        """
        Pick a fresh timestamped filename for the current game's auto-
        saved log.  Called on scene construction and on new-game (``n``
        key); *not* on undo, so undoing writes back to the same file.

        No file is created until the first move is played — a launch
        where the user just looks and quits leaves no empty log behind.
        """
        if not self.autosave_log:
            self._autolog_path: Optional[Path] = None
            return
        stamp = time.strftime("%Y%m%d-%H%M%S")
        Path(self.log_dir).mkdir(parents=True, exist_ok=True)
        self._autolog_path = Path(self.log_dir) / f"game-{stamp}.txt"

    def _autosave(self):
        """
        Rewrite :attr:`_autolog_path` from scratch so it always mirrors
        :attr:`_move_log` exactly.  A full rewrite is fine — sub-hundred
        plies, one short line each — and means undo just works (the
        on-disk log shrinks to match).
        """
        if self._autolog_path is None:
            return
        topo_name = type(self.topology).__name__
        header = (f"{topo_name} n={self.n}  "
                  f"result={self._game_over or 'in-progress'}")
        save_game_log(self._autolog_path, self._move_log, header=header)

    def save_log(self, path: Optional[str | Path] = None) -> Path:
        """
        Write the move history to disk in long-algebraic (UCI) format,
        one token per line.  Returns the written path.

        This is the manual ``s``-key snapshot.  If :attr:`autosave_log`
        is on (default), the same content is already on disk at
        :attr:`_autolog_path` — use this when you want an *additional*
        copy under a name you control.

        If ``path`` is ``None``, the autosave path is reused (or a
        fresh timestamp generated if autosave is off).  Load later with
        :func:`manim_chess.notation.load_game_log` and feed to
        :class:`GameScene` for animated replay.
        """
        if path is None:
            path = self._autolog_path
            if path is None:   # autosave disabled → mint a fresh name
                stamp = time.strftime("%Y%m%d-%H%M%S")
                path = Path(self.log_dir) / f"game-{stamp}.txt"
        path = Path(path)
        topo_name = type(self.topology).__name__
        header = (f"{topo_name} n={self.n}  plies={len(self._move_log)}  "
                  f"result={self._game_over or 'in-progress'}")
        save_game_log(path, self._move_log, header=header)
        return path

    # --------------------------------------------------------------- undo / new

    def _undo(self):
        """Revert the last half-move by replaying the truncated log."""
        if not self._move_log:
            self._update_hud("nothing to undo")
            return
        truncated = self._move_log[:-1]
        # Cheapest correct approach: replay into a fresh state.  For 8×8
        # and sub-hundred-ply games this is instantaneous.
        replay = self.initial_state()
        for s, d, p in truncated:
            replay.apply(s, d, p)
        self._build_board(replay)
        self._move_log = truncated       # restore after _build_board wiped it
        self._autosave()                 # rewrite → on-disk log shrinks too
        self._update_hud("undone")

    def _new_game(self):
        # Pick a fresh filename.  The *previous* game's final state is
        # already on disk from its last _execute_move's autosave, so we
        # don't touch it.  The new file won't be created until the
        # first move is played (by the human or _maybe_auto_engine).
        self._open_game_log()
        self._build_board()
        self._update_hud("new game")
        self._maybe_auto_engine()

    # =========================================================================
    #   manimgl event-handler overrides
    # =========================================================================

    def on_mouse_press(self, point, button, mods):
        # Let manimgl do its bookkeeping (mouse_drag_point, event dispatch)
        super().on_mouse_press(point, button, mods)

        if self._animating or self._game_over:
            return
        # Clicks are for *human* sides only.
        if self.board.state.turn in self.engine_plays:
            return

        sq = self._pick_tile(np.asarray(point))
        if sq is None:
            self._deselect()
            return

        state = self.board.state
        occupant = state.pieces.get(sq)

        if self._selected is None:
            # first click: must land on one of *our* pieces
            if occupant is not None and occupant.color is state.turn:
                self._select(sq)
            return

        # second click: is this a legal destination?
        if sq in self._legal_dests:
            cand = self._legal_dests[sq]
            self._execute_move(self._selected, sq, cand.promotion)
            # If the reply is engine-controlled, play it straight away.
            self._maybe_auto_engine()
            return

        # clicked another of our own pieces → re-select
        if occupant is not None and occupant.color is state.turn:
            self._deselect()
            self._select(sq)
            return

        # anything else → cancel
        self._deselect()

    def on_key_press(self, symbol, modifiers):
        # Chain to Scene's handler so built-ins (d/f/r/scroll, Cmd+Q, …)
        # keep working.
        super().on_key_press(symbol, modifiers)

        if self._animating:
            return

        if symbol == _ESC:
            self._deselect()
        elif symbol == _LOW_U:
            self._deselect()
            self._undo()
        elif symbol == _LOW_N:
            self._deselect()
            self._new_game()
        elif symbol == _LOW_S:
            path = self.save_log()
            self._update_hud(f"saved → {path.name}")
        elif symbol == _SPACE:
            # Manual step — useful in engine-vs-engine mode, or to let
            # the engine move first as white in human-vs-engine.
            if (not self._game_over and
                    self.board.state.turn in self.engine_plays):
                self._engine_step()
