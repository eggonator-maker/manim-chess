# manim-chess

Flexible multi-surface chess visualisation for **manimgl** (3b1b's OpenGL
version of manim).  Render and replay chess on flat boards, cylinders,
tori — or any surface you can parameterise.

Aimed at mathematicians who want to *show* what "chess on a torus"
actually looks like without wrestling with a game engine.

---

## Quick start

All commands run from the **repository root** (one level up from this file).

```bash
# one-time setup  (from repo root)
python3 -m venv .venv
.venv/bin/pip install -e manim             # the vendored manimgl
.venv/bin/pip install trimesh pywavefront  # deps manim's setup misses
.venv/bin/pip install -e .                 # this plugin (root pyproject)

# render still-frame demos (instant)
.venv/bin/manimgl scenes.py FlatDemo     -os
.venv/bin/manimgl scenes.py CylinderDemo -os
.venv/bin/manimgl scenes.py TorusDemo    -os

# replay a real game from games.csv (final mating position)
.venv/bin/manimgl scenes.py GameReplay   -os

# actually watch a piece wrap around the cylinder (short video)
.venv/bin/manimgl scenes.py CylinderWrapMove -ow -l

# play live two-player chess — click to move, orbit the camera
.venv/bin/manimgl scenes.py PlayFlat
.venv/bin/manimgl scenes.py PlayCylinder
.venv/bin/manimgl scenes.py PlayTorus

# human vs random engine / engine vs engine
.venv/bin/manimgl scenes.py PlayVsEngine     # you = white, engine auto-replies
.venv/bin/manimgl scenes.py WatchEngines     # space to step one ply
.venv/bin/manimgl scenes.py WatchEnginesCyl  # same, on a cylinder
```

Output PNGs land in `./videos/` (at repo root).

---

## Interactive play

The three `Play*` scenes open a live window where you can actually play
the game and feel how the topology changes things.  No flags needed —
just `manimgl scenes.py PlayCylinder` and start clicking.

| Action           | Control                                      |
|------------------|----------------------------------------------|
| Select / move    | **Left click** a piece, then a highlighted square |
| Engine step      | **`Space`** (when engine is side-to-move)    |
| Save game log    | **`s`** → writes `game-<timestamp>.txt`      |
| Orbit camera     | Hold **`d`** + move mouse                    |
| Pan camera       | Hold **`f`** + move mouse                    |
| Zoom             | **Scroll**                                   |
| Reset camera     | **`r`**                                      |
| Deselect         | **`Esc`** (or click an empty square)         |
| Undo move        | **`u`**                                      |
| New game         | **`n`**                                      |
| Quit             | **`⌘Q`** / **`Ctrl+Q`**                      |

How it works: `InteractiveChess._pick_tile()` casts a ray from the camera
through the click point and returns the **nearest tile along the ray**.  On
a closed surface (cylinder, torus) this automatically picks the
front-facing tile — a click on the front of the tube hits file 0, not
file 4 behind it, even though both lie on the same ray.

The HUD announces `(in check!)` when appropriate and switches to
`CHECKMATE — <side> wins` or `STALEMATE — draw` at game end; clicks are
ignored until you `u`ndo or press `n` for a new game.

### Playing against the engine

Set `engine_plays` to let the built-in random engine control one or both
sides.  The engine calls `RuleSet.legal_moves()` (strict legality) and
picks uniformly at random with a configurable capture bias.

```python
from manim_chess import InteractiveChess, Color, CylinderTopology

class HumanVsEngine(InteractiveChess):
    topology_cls  = CylinderTopology
    engine_plays  = frozenset({Color.BLACK})   # you play white; engine auto-replies
    engine_seed   = 42                         # reproducible demo; None = random
    engine_prefers_captures = 0.4
```

When **both** sides are engine-controlled the scene waits for `Space` to
step each ply, so you can watch at your own pace and orbit the camera
between moves.

#### Plugging in a real engine

The engine hook is a single method — override `_engine_pick()` and return
a `Candidate` (or `None` if there are no legal moves).  Everything else —
animation, state update, check/mate detection, logging — is unchanged.

```python
from manim_chess import InteractiveChess, Candidate, Color

class GreedyEngine(InteractiveChess):
    """Pick the move that captures the most material (1-ply greedy)."""
    engine_plays = frozenset({Color.BLACK})

    _VALUES = {"P": 1, "N": 3, "B": 3, "R": 5, "Q": 9, "K": 0}

    def _engine_pick(self) -> Candidate | None:
        cands = self.rules.legal_moves(self.board.state)
        if not cands:
            return None
        return max(cands, key=lambda c: self._VALUES[c.capture.ptype.value]
                                         if c.capture else 0)
```

For **flat 8×8 only**, you can plug `bulletchess` (Python ≥ 3.13) straight
in as a state backend — it exposes the same `apply` / `undo` / piece-map
surface that the renderer expects, plus real move generation, en-passant,
castling rights, and the 50-move rule.  Keep the built-in `RuleSet` for
visualising legal-move highlights (it's topology-aware; bulletchess
isn't), but let bulletchess own the canonical state and evaluation:

```python
import bulletchess
from manim_chess import InteractiveChess, Candidate, Color, FlatTopology

class BulletEngine(InteractiveChess):
    """Negamax search via bulletchess, on the flat board only."""
    topology_cls = FlatTopology
    engine_plays = frozenset({Color.BLACK})

    def initial_state(self):
        self._bc = bulletchess.Board()          # shadow state for search
        return super().initial_state()          # renderer uses ours

    def _execute_move(self, src, dst, promotion=None):
        # keep the two states in sync
        self._bc.apply(src, dst, promotion)
        super()._execute_move(src, dst, promotion)

    def _engine_pick(self) -> Candidate | None:
        mv = self._bc.search(depth=4)           # bulletchess search
        if mv is None:
            return None
        # translate back into our Candidate vocabulary
        p = self.board.state.pieces[mv.origin]
        cap = self.board.state.pieces.get(mv.destination)
        return Candidate(mv.origin, mv.destination, p, cap, mv.promotion)

    def _undo(self):
        self._bc.undo()
        super()._undo()
```

The `Candidate` contract is tiny — `(origin, destination, piece, capture,
promotion)` — so any engine that can emit square-pair moves slots in the
same way.  For exotic topologies (cylinder, torus, Möbius) you're on your
own for evaluation; the built-in `RuleSet.legal_moves()` at least gives
you the *legal* move set to search over.

### Recording and replaying games

Press `s` at any time to write the move log to a timestamped
`game-*.txt` in `log_dir` (current directory by default).  The format is
long-algebraic (`e2e4`, `e7e8q`) — one token per line, readable without
position context.  Replay it with `GameScene`:

```python
from manim_chess import GameScene, CylinderTopology

class Replay(GameScene):
    topology_cls = CylinderTopology
    log_path     = "game-20260227-120105.txt"
    move_speed   = 0.4
    def construct(self):
        self.setup_board()
        self.play_game()          # or self.step_to(N) for a snapshot
```

Roll your own variant — topology, ruleset, starting position, and engine
all compose:

```python
from manim_chess import InteractiveChess, TorusTopology, RuleSet, PieceType, GameState, Color

class PlayMyVariant(InteractiveChess):
    topology_cls = TorusTopology
    default_frame_orientation = (-35, 60)
    rules = RuleSet(max_range={PieceType.QUEEN: 3})
    engine_plays = frozenset({Color.BLACK})
    board_scale = 0.5
    move_speed  = 0.4

    def initial_state(self):
        # torus needs armies offset inward — the standard position is an
        # immediate checkmate because the back ranks touch across the seam
        s = GameState(self.topology, populate=False)
        ...  # place pieces
        return s
```

---

## Architecture

```
manim_chess/
├── topology.py      board geometry — the ONLY place that knows 3-D shapes
│                      └─ BoardTopology (abstract)
│                      └─ FlatTopology, CylinderTopology, TorusTopology
├── state.py         GameState, Piece, Color, PieceType  (pure python)
├── rules.py         RuleSet — topology-aware movement via step()/ray()
├── notation.py      SAN parser  →  Move dataclass
├── board.py         ChessBoard(VGroup)  — the renderer
├── game_scene.py    GameScene  — load_pgn / play_game / step_to / highlight_legal
├── interactive.py   InteractiveChess — click-to-play scene with ray-based tile picking
└── synthetic.py     random_game() — legal-move generator for any topology
```

**Key design invariant:** only `topology.py` knows about 3-D embeddings.
Rules, state, and notation are written against the abstract `step()`/`ray()`
interface, so they work unchanged on any surface.

---

## Adding a new topology

Override **three things** in a subclass of `BoardTopology`, and optionally
declare which way your normal points:

```python
from manim_chess import BoardTopology
import math, numpy as np

class MobiusTopology(BoardTopology):
    _periodic = (True, False)     # files wrap (with a twist), ranks don't
    samples_per_edge = 4          # curved patches need > 1 sample
    _normal_sign = -1             # cross(∂u,∂v) points inward with this winding

    def _wrap(self, f, r):
        """Canonicalise (or reject) a raw (file, rank) pair."""
        wraps, f = divmod(f, self.n)
        if wraps % 2:                       # odd wrap = flip the strip
            r = self.n - 1 - r
        return (f, r) if 0 <= r < self.n else None

    def _embed(self, u, v):
        """Map continuous (u, v) ∈ [0, n]² to a point in ℝ³."""
        theta = 2 * math.pi * u / self.n
        twist = theta / 2
        w = (v - self.n / 2) * 0.3
        R = 2.0
        return np.array([
            (R + w * math.cos(twist)) * math.cos(theta),
            (R + w * math.cos(twist)) * math.sin(theta),
             w * math.sin(twist),
        ])
```

Rendering, piece-path construction, and legal-move generation all come for
free.  `ChessBoard(MobiusTopology(8))` just works.

**About `_normal_sign`:** whether `cross(∂u_embed, ∂v_embed)` points
*outward* (toward the side pieces sit on) or *inward* depends entirely on
how you wound your parameterisation.  Rather than force every `_embed` to
a particular handedness, each subclass just declares the sign.  If you
get it wrong the symptom is obvious — pieces appear sunk *into* the
surface and the opaque shell covers the front tiles instead of the back.
Flip to `-1` and re-render.  (The bundled cylinder and torus both use
`-1`; flat boards use the default `+1`.)

---

## Customising piece rules

Restrict slider range (sensible on periodic topologies where an unbounded
bishop hits half the board in one move):

```python
from manim_chess import RuleSet, PieceType

rules = RuleSet(max_range={PieceType.BISHOP: 3, PieceType.QUEEN: 4})
```

Redefine movement entirely by subclassing and overriding one generator:

```python
class NightriderRules(RuleSet):
    """Knight becomes a nightrider — slides along knight-moves."""
    def _gen_knight(self, state, sq, piece):
        return self._slide(state, sq, piece, self._KNIGHT)
```

Each generator receives `(state, sq, piece)` and yields `Candidate` objects.
Use the `_slide()` / `_hop()` helpers to compose new movement patterns.

---

## Loading and replaying games

```python
from manim_chess import GameScene, FlatTopology

class MyReplay(GameScene):
    topology_cls = FlatTopology
    csv_path     = "manim/games.csv"      # the bundled Lichess dataset
    csv_row      = 2                       # pick any row
    move_speed   = 0.4                     # seconds per ply

    def construct(self):
        self.setup_board()
        self.play_game()                   # animate every ply
        # OR:
        # self.step_to(20)                 # jump straight to ply 20
        # self.highlight_legal("e4")       # overlay legal moves from e4
```

SAN tokens (`d4`, `Nxc6`, `O-O`, `e8=Q`, …) are parsed against the current
position, so illegal-in-context moves are caught at load time with a clear
error.

---

## Using `ChessBoard` directly

`ChessBoard` is a `Group`, so every manim transform composes:

```python
from manimlib import ThreeDScene, FadeIn, ScaleInPlace, Rotating
from manim_chess import ChessBoard, TorusTopology

class Spin(ThreeDScene):
    def construct(self):
        board = ChessBoard(TorusTopology(8), scale=0.5)
        self.play(FadeIn(board))
        self.play(ScaleInPlace(board, 1.3))
        self.play(Rotating(board, angle=6.28, run_time=4))
```

It's a `Group` (not a `VGroup`) because the opaque shell is a `Surface`
(triangle mesh, not bézier) and `VGroup` rejects non-VMobject children.
In practice every transform you'd apply to a `VGroup` works identically.
See [Rendering & opacity](#rendering--opacity) below for why the shell
exists.

Key `ChessBoard` methods:

| Method                         | Purpose                                        |
|--------------------------------|------------------------------------------------|
| `.tile(sq)`                    | Get the `ChessSquare` polygon at `(file, rank)`|
| `.piece_at(sq)`                | Get the piece glyph mobject (or `None`)        |
| `.move_piece(src, dst)`        | Returns `[MoveAlongPath, …]` — feed to `play()`|
| `.highlight_legal(sq, rules)`  | Overlay dots (quiet) / rings (capture)         |
| `.clear_highlights()`          | Remove overlay                                 |

Piece movement uses `MoveAlongPath` with a `ParametricCurve` sampled from
`topology.path_parametric()`, so wraps on periodic surfaces are automatically
traced the *short way around*.

### Composing with other mobjects

Annotating the board — arrows, labels, extra surfaces — works exactly as
with any manim `Group`.  The only thing to keep in mind is **the depth
buffer**: the board's shell and piece glyphs have GL depth testing on, so
an ordinary `VMobject` sitting *behind* the cylinder will still draw on
top of it (VMobject fills don't depth-test, by design — see the next
section).  Three patterns cover most cases:

| You want…                               | Do this                                                                   |
|-----------------------------------------|---------------------------------------------------------------------------|
| HUD text, captions, legend              | `mob.fix_in_frame()` — draws in screen space, ignores the depth buffer entirely |
| An arrow / label floating near one face | Place it on the camera side and forget about it — depth-tested things correctly hide behind it |
| An overlay *on the surface* (heatmap, threat grid) | `mob.apply_depth_test()` and lift it a hair along `topology.square_normal(sq)` so it wins against the shell. Stroke-only mobjects and `Surface` patches depth-test safely; big filled `Polygon`s do not. |

If you need the board *itself* to be transparent (e.g. ghosting two
positions through each other), pass `solid=False` at construction.  That
drops the shell and draws the `ChessSquare` polygons directly — the
original see-through wireframe look.  (Pieces are still depth-tested
against each other, which is usually what you want even on a
see-through board; turn it off per-board with
`board.pieces.deactivate_depth_test()` if not.)

```python
ghost = ChessBoard(CylinderTopology(8), solid=False, scale=0.7)
ghost.set_opacity(0.25)
self.add(solid_board, ghost)
```

---

## Rendering & opacity

*Why is the board a `Surface` mesh and not just filled polygons?*

manimgl's VMobject fill shader doesn't rasterise a shape directly — it
emits overlapping positively- and negatively-oriented triangles whose
signed alpha values *cancel* via blend arithmetic
(`quadratic_bezier/fill/frag.glsl`: `if(orientation < 0) a = -a/(1-a)`).
This is elegant and general but **fundamentally incompatible with the GL
depth test**: the cancelling triangles get z-rejected and the fill
corrupts.  So you can't make polygon tiles self-occlude on a closed
surface by calling `apply_depth_test()` — you see through to the back of
the cylinder regardless of `fill_opacity`.

`ChessBoard` therefore builds its visible surface from
`ParametricSurface` patches — one per tile, bundled in an `SGroup` — that
render as honest `moderngl.TRIANGLES` with depth testing on by default.
These occlude correctly.  The `ChessSquare` polygons are still
constructed, but in solid mode they're invisible (`fill_opacity=0,
stroke_width=0`) and exist purely as coordinate anchors:
`tile.get_center()` for click-picking and path construction stays in sync
with the rendered shell because both live in the same `Group` and get the
same transforms.

**Piece glyphs** have the same winding-trick problem, with an extra
twist: white and black armies face *opposite* directions (via
`_orient_frame`, so the armies visibly face each other) and this flips
the fill shader's orientation determinant for one side.  With depth
testing on, one army renders solid and the other hollow.  The fix is
simpler than the board — glyphs are drawn **stroke-only**
(`fill_opacity=0, stroke_width=4`) with the stroke colour differentiating
the sides.  Unicode chess glyphs are essentially line drawings anyway, so
a thick coloured outline reads as "white piece" / "black piece" just
fine.  Stroke paths depth-test cleanly because they don't use the
winding trick.

Summary of what each sub-mobject actually is:

| Layer        | Mobject type               | Depth tested? | Visible? | Role                  |
|--------------|----------------------------|---------------|----------|-----------------------|
| `shell`      | `SGroup[ParametricSurface]`| yes (default) | yes      | draws the checkerboard|
| `tiles`      | `VGroup[Polygon]`          | no            | no\*     | click targets / anchors|
| `pieces`     | `VGroup[Text]`             | yes (explicit)| yes      | stroke-only glyphs    |
| `highlights` | `VGroup[Dot]`              | yes (explicit)| yes      | legal-move overlays   |

\* visible in `solid=False` mode — the original see-through behaviour.

---

## Interactivity & other scene content

`InteractiveChess` overrides `Scene.on_mouse_press` and
`Scene.on_key_press` to capture clicks and keystrokes.  Both handlers
**chain to `super()`** first, so manimgl's built-in controls keep working
unchanged: `d`+drag to orbit, `f`+drag to pan, scroll to zoom, `r` to
reset camera, `⌘Q` to quit.  If you subclass `InteractiveChess` and add
your own handlers, do the same — chain to `super()` before (or after)
your logic.

**Mouse clicks are globally captured.** The ray-picker fires on *every*
left-click, whether or not you clicked on the board.  If you add a
button-like mobject to the scene and want to handle clicks on it
yourself, override `on_mouse_press`, test your mobject first, and only
call `super().on_mouse_press(...)` if you *didn't* consume the click:

```python
class AnnotatedPlay(InteractiveChess):
    def construct(self):
        super().construct()
        self.swap_btn = Rectangle(...).fix_in_frame()   # a HUD button
        self.add(self.swap_btn)

    def on_mouse_press(self, point, button, mods):
        if self._inside(self.swap_btn, point):
            self._swap_perspective()
            return                          # consume — don't pass to board
        super().on_mouse_press(point, button, mods)
```

**The `_animating` guard.**  While a `self.play(...)` is in flight,
`_animating` is `True` and both handlers early-return — so mashing the
mouse during a piece slide can't corrupt the state machine.  If your
subclass starts its own animations (camera flyovers, reveal sequences),
set `self._animating = True` for the duration to inherit the same
click-immunity.

**HUD elements** use `fix_in_frame()` so they draw in screen space and
bypass the depth buffer entirely — they'll sit on top of the board
regardless of camera angle.  This is what you want for any UI chrome.

**Keyboard namespace.**  `InteractiveChess` claims `u` (undo), `n` (new
game), `s` (save log), `Space` (engine step), and `Esc` (deselect).  If
your overlay needs hotkeys, pick others or intercept before `super()`.

---

## Synthetic games

No real corpus exists for torus chess, so generate one:

```python
from manim_chess import TorusTopology, RuleSet, random_game

moves = random_game(TorusTopology(8), RuleSet(), plies=40, seed=42)
# → list[Move], each fully-resolved and ready for GameScene.play_game()
```

`prefer_captures=0.3` biases the RNG towards contact so demos don't just
shuffle pieces endlessly.

---

## Running the tests

```bash
.venv/bin/python manim-chess/tests/test_logic.py
```

33 assertions cover topology wrapping, shortest-path deltas, move generation
across all three topologies, SAN parsing (including a regression test for
`Nxa3`), full-game replay of a 61-ply Lichess game, strict-legality (pins,
can't-move-into-check, scholar's mate, stalemate), check delivered via
cylinder seam wrap, UCI-notation roundtrip, and game-log save/load/replay.

---

## Check, checkmate, and strict legality

`RuleSet.legal_moves()` and `RuleSet.moves_from()` return **strictly legal**
moves — pseudo-legal candidates filtered by "playing this doesn't leave my
own king in check".  This makes pins, forced check-evasion, and terminal-
position detection work on *any* topology with no extra code:

```python
rules.is_in_check(state)           # → bool
rules.game_over(state)             # → "checkmate" | "stalemate" | None
```

Attack is defined purely via the pseudo-legal generators, so a rook
delivering check by wrapping around a cylinder seam is detected the same
way as one attacking along an open file on a flat board.

**One consequence:** the standard 8×8 army arrangement is an *immediate
checkmate* on a torus — ranks wrap, so the two back ranks sit one step
apart across the seam and both kings are under fire from the enemy K, Q,
B, and N before anyone has moved.  The `PlayTorus` scene sidesteps this
with an offset setup (armies on ranks 1–2 and 5–6 with a two-rank buffer
through the seam); see `_torus_start()` in `scenes.py`.

---

## What's deliberately **not** implemented (scope control)

* **En-passant, castling-rights tracking, 50-move rule** — the `GameState`
  handles castling when the king moves two files, but doesn't track whether
  you've *lost* the right.  Swap in `bulletchess.Board` (Python ≥ 3.13) for
  flat 8×8 strict play; the `apply`/`undo` interface matches.
* **Castle-through-check** — castling is only reachable via SAN (`O-O`),
  not via click-to-play (the king's move generator is single-step), so the
  strict-legality filter never sees it.
