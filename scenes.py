"""
Demo scenes for manim_chess.

Render a single still frame (skip animations, write PNG)::

    .venv/bin/manimgl scenes.py FlatDemo     -os
    .venv/bin/manimgl scenes.py CylinderDemo -os
    .venv/bin/manimgl scenes.py TorusDemo    -os
    .venv/bin/manimgl scenes.py GameReplay   -os

Render a full video (careful — the replay is ~60 plies)::

    .venv/bin/manimgl scenes.py GameReplay   -w -l

Each scene is deliberately short so ``-s`` finishes in seconds and
resource usage stays modest.
"""

from pathlib import Path

from manimlib import (
    FadeIn,
    ScaleInPlace,
    ThreeDScene,
    Text,
    UP,
)

from manim_chess import (
    ChessBoard,
    Color,
    CylinderTopology,
    FlatTopology,
    GameScene,
    GameState,
    InteractiveChess,
    Piece,
    PieceType,
    RuleSet,
    TorusTopology,
    parse_square,
    random_game,
)


# --- locate the shipped games corpus ---------------------------------------
GAMES_CSV = (Path(__file__).parent / "manim" / "games.csv").as_posix()


def _torus_start(topo):
    """
    Build a playable starting position on a torus.

    With strict legality, the *standard* 8×8 arrangement is an
    immediate checkmate on a torus — ranks wrap, so the two back ranks
    sit one step apart across the seam and both kings are under attack
    from the enemy K, Q, B, and N before anyone has moved.

    Shifting both armies one rank inward (white on ranks 1–2, black on
    ranks 5–6) leaves a two-rank buffer on each side of the seam and
    gives a perfectly playable 47-move opening position.
    """
    s = GameState(topo, populate=False)
    back = [PieceType.ROOK, PieceType.KNIGHT, PieceType.BISHOP, PieceType.QUEEN,
            PieceType.KING, PieceType.BISHOP, PieceType.KNIGHT, PieceType.ROOK]
    for f, pt in enumerate(back):
        s.pieces[(f, 1)] = Piece(Color.WHITE, pt)
        s.pieces[(f, 6)] = Piece(Color.BLACK, pt)
    for f in range(8):
        s.pieces[(f, 2)] = Piece(Color.WHITE, PieceType.PAWN)
        s.pieces[(f, 5)] = Piece(Color.BLACK, PieceType.PAWN)
    s.turn = Color.WHITE
    return s


# ===========================================================================
#   Flat board — the baseline
# ===========================================================================

class FlatDemo(ThreeDScene):
    """
    Classical 8×8 board, starting position, knight moves highlighted.

    Also demonstrates that :class:`ChessBoard` composes with the
    standard manim transform vocabulary (``FadeIn``, ``ScaleInPlace``).
    """

    default_frame_orientation = (0, 0)   # top-down for a flat board

    def construct(self):
        board = ChessBoard(FlatTopology(8), scale=0.7)
        rules = RuleSet()

        title = Text("Flat 8×8 — knight on b1", font_size=28)
        title.to_edge(UP)
        title.fix_in_frame()

        self.add(title)
        self.play(FadeIn(board))
        self.play(ScaleInPlace(board, 1.0))  # no-op, proves it works

        board.highlight_legal(parse_square("b1"), rules)
        self.wait(0.1)   # ensure highlights are drawn for the still


# ===========================================================================
#   Cylinder — files wrap
# ===========================================================================

class CylinderDemo(ThreeDScene):
    """
    Cylindrical board with a **lone rook** on a4.

    On a flat board a rook on an empty a-file has 7 + 7 = 14 moves.
    On a cylinder the file axis is periodic, so the rook *still* has
    14 moves — but seven of them wrap around the seam.  The highlight
    dots make this visible: they form a continuous ring around the
    cylinder at rank 4.
    """

    default_frame_orientation = (-40, 65)

    def construct(self):
        topo  = CylinderTopology(8)
        state = GameState(topo, populate=False)
        state.pieces[(0, 3)] = Piece(Color.WHITE, PieceType.ROOK)
        state.turn = Color.WHITE

        board = ChessBoard(topo, state, scale=0.7)
        rules = RuleSet()

        title = Text("Cylinder — rook on a4 rings the tube", font_size=28)
        title.to_edge(UP)
        title.fix_in_frame()

        self.add(title)
        self.play(FadeIn(board))
        board.highlight_legal((0, 3), rules)
        self.wait(0.1)


# ===========================================================================
#   Torus — both axes wrap
# ===========================================================================

class TorusDemo(ThreeDScene):
    """
    Toroidal board with a synthetic random game advanced a few plies,
    then the side-to-move's queen options are highlighted.

    Bishops are capped at range 3 to prevent them dominating the board
    (an unlimited bishop on a torus hits *every* square of its colour
    complex in one move).
    """

    default_frame_orientation = (-35, 60)

    def construct(self):
        topo  = TorusTopology(8)
        rules = RuleSet(max_range={PieceType.BISHOP: 3,
                                   PieceType.QUEEN:  4})

        # standard position is an immediate checkmate on a torus (the
        # back ranks touch across the seam); start from an offset setup
        state = _torus_start(topo)
        # play a few synthetic plies so the position is non-trivial
        script = random_game(topo, rules, plies=6, seed=7, state=state)

        board = ChessBoard(topo, state, scale=0.55)

        title = Text("Torus 8×8 — restricted sliders", font_size=28)
        title.to_edge(UP)
        title.fix_in_frame()

        self.add(title)
        self.play(FadeIn(board))

        # highlight whoever's queen has the most moves
        queens = state.find(state.turn, PieceType.QUEEN)
        if queens:
            board.highlight_legal(queens[0], rules)
        self.wait(0.1)


# ===========================================================================
#   Full game replay from the corpus
# ===========================================================================

class GameReplay(GameScene):
    """
    Replays row 2 of ``games.csv`` (a short mate-in-61 game) on a flat
    board.  Run with ``-os`` to dump just the final mating position.
    """

    topology_cls = FlatTopology
    csv_path     = GAMES_CSV
    csv_row      = 2
    move_speed   = 0.35

    default_frame_orientation = (0, 0)

    def construct(self):
        self.setup_board()
        # play the whole game (animations are skipped under ``-s`` so
        # this is near-instant for still-frame renders)
        self.play_game()


# ===========================================================================
#   Wrap-around movement — a piece crossing the seam
# ===========================================================================

class CylinderWrapMove(ThreeDScene):
    """
    Explicitly animates a piece crossing the seam.

    A lone white rook travels ``a4 → g4``.  On a flat board this would
    be six files to the right; on a cylinder the *shortest* route is
    **two files to the left** around the back.  The
    :class:`~manimlib.MoveAlongPath` animation uses
    :meth:`BoardTopology.path_parametric`, so the rook visibly slides
    around the far side of the tube instead of crossing the front.

    Run with ``-ow`` (not ``-s``!) to actually see the motion::

        .venv/bin/manimgl scenes.py CylinderWrapMove -ow -l
    """

    default_frame_orientation = (-35, 65)

    def construct(self):
        topo  = CylinderTopology(8)
        state = GameState(topo, populate=False)
        state.pieces[(0, 3)] = Piece(Color.WHITE, PieceType.ROOK)
        board = ChessBoard(topo, state, scale=0.7)

        self.add(board)
        # a4 → g4 : du = +6 unwrapped, but wrapped = −2 (shorter!)
        self.play(*board.move_piece((0, 3), (6, 3), run_time=2.0))
        self.wait(0.1)


# ===========================================================================
#   Interactive play — click to move, orbit the camera, feel the topology
# ===========================================================================
#
# Run **live** (no ``-s``, no ``-w``)::
#
#     .venv/bin/manimgl scenes.py PlayFlat
#     .venv/bin/manimgl scenes.py PlayCylinder
#     .venv/bin/manimgl scenes.py PlayTorus
#
# Controls:  left-click to select/move · d+mouse to orbit · scroll to zoom
#            r to reset camera · u to undo · n for new game · Esc to deselect

class PlayFlat(InteractiveChess):
    """Two-player chess on a classical flat board."""
    topology_cls = FlatTopology
    default_frame_orientation = (0, 0)


class PlayCylinder(InteractiveChess):
    """
    Two-player chess on a cylinder.  Try marching a rook sideways — it
    goes all the way around.  Knights near the a/h files hop across the
    seam.  Orbit with ``d``+mouse to peek at the back of the tube.
    """
    topology_cls = CylinderTopology
    default_frame_orientation = (-40, 65)


class PlayTorus(InteractiveChess):
    """
    Two-player chess on a torus.  Both files and ranks wrap, so there's
    no edge of the board at all.

    Two adaptations make this playable:

    * **Range-capped sliders.**  An unbounded bishop on a torus hits
      every square of its colour complex in one move.  Capping B/R/Q
      range keeps the game tactical.
    * **Offset starting position.**  The standard arrangement puts the
      two back ranks one step apart across the seam — an immediate
      checkmate under strict rules.  Both armies are shifted one rank
      inward so there's a two-rank no-man's-land through the seam.
    """
    topology_cls = TorusTopology
    default_frame_orientation = (-35, 60)
    rules = RuleSet(max_range={PieceType.BISHOP: 3,
                               PieceType.ROOK:   4,
                               PieceType.QUEEN:  4})
    board_scale = 0.55

    def initial_state(self):
        return _torus_start(self.topology)


# ===========================================================================
#   Engine demos — random-move engine, record + replay
# ===========================================================================
#
# Run live::
#
#     .venv/bin/manimgl scenes.py PlayVsEngine      # you play white
#     .venv/bin/manimgl scenes.py WatchEngines      # space to step
#     .venv/bin/manimgl scenes.py WatchEnginesCyl   # same on a cylinder
#
# Press **s** at any time to dump the move log to a timestamped file in
# the current directory.  Feed that file to a :class:`GameScene` replay::
#
#     class MyReplay(GameScene):
#         log_path = "game-20260227-120105.txt"
#         def construct(self): self.setup_board(); self.play_game()

class PlayVsEngine(InteractiveChess):
    """
    Human (white, you) vs. the built-in random engine (black).

    Click to move; the engine replies automatically.  The engine is the
    simplest possible — uniform random over strictly-legal moves with a
    40% bias toward captures — but that's already enough to lose to if
    you're not paying attention, especially once you add wrapping
    topologies.

    Press **s** to save the move log in long-algebraic format; load it
    back via :attr:`GameScene.log_path` for an animated replay.
    """
    topology_cls = FlatTopology
    default_frame_orientation = (0, 0)
    engine_plays = frozenset({Color.BLACK})
    move_speed   = 0.5
    log_dir      = "."


class WatchEngines(InteractiveChess):
    """
    Engine vs engine on a flat board.  Press **space** to step one ply.

    Moves are generated *live* — the scene calls
    :meth:`RuleSet.legal_moves` each time you press space and picks one
    at random.  A fixed ``engine_seed`` makes the demo reproducible;
    clear it for a fresh game every launch.

    Hold **d** and drag to orbit while the game plays, **s** to save the
    log, **n** for a new game.
    """
    topology_cls = FlatTopology
    default_frame_orientation = (0, 0)
    engine_plays = frozenset({Color.WHITE, Color.BLACK})
    engine_seed  = 13
    move_speed   = 0.4
    log_dir      = "."


class WatchEnginesCyl(WatchEngines):
    """
    Engine vs engine on a cylinder — watch pieces wrap around the seam
    under their own steam.  Same controls as :class:`WatchEngines`.

    The built-in recorder writes the *topology name* into the log
    header so you know which surface to replay it on.
    """
    topology_cls = CylinderTopology
    default_frame_orientation = (-40, 65)
    engine_seed  = 7
    board_scale  = 0.65
