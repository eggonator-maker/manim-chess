"""
Manim rendering layer — the only file that imports :mod:`manimlib`.

Two user-facing mobjects:

:class:`ChessSquare`
    A single board tile (a :class:`~manimlib.Polygon` whose vertices are
    sampled from the topology's embedding).  Invisible in solid mode —
    it's a click-target / coordinate anchor; the checker pattern is
    drawn by the shell.

:class:`ChessBoard`
    A :class:`~manimlib.Group` that owns four sub-mobjects:

        * ``shell``      — an opaque :class:`~manimlib.SGroup` of
          :class:`~manimlib.ParametricSurface` patches, one per tile.
          This is what actually draws the board (depth-tested triangle
          mesh, so closed surfaces self-occlude properly).
        * ``tiles``      — one :class:`ChessSquare` per board square
          (invisible in solid mode; purely for ``tile.get_center()``
          and the interactive ray-picker).
        * ``pieces``     — stroke-only unicode glyphs, depth-tested so
          the shell occludes those on the far side.
        * ``highlights`` — transient overlays (legal-move dots, capture
          rings) managed by :meth:`highlight_legal`.

    It's a ``Group`` not a ``VGroup`` because the shell is a ``Surface``
    (not a VMobject) and ``VGroup`` rejects those.  Every transform
    you'd use on a ``VGroup`` — ``FadeIn(board)``, ``board.scale(0.5)``,
    ``Rotating(board, ...)`` — works identically.

Design choice: the board does **not** embed a :class:`~.rules.RuleSet`.
It renders whatever the caller tells it.  This keeps the visual layer
dumb and the logic layer testable.
"""

from __future__ import annotations

from typing import Dict, Optional

import numpy as np
from manimlib import (
    BLACK,
    Dot,
    FadeOut,
    Group,
    MoveAlongPath,
    ParametricCurve,
    ParametricSurface,
    Polygon,
    RED,
    SGroup,
    Text,
    VGroup,
    WHITE,
    YELLOW,
)
from manimlib.utils.space_ops import z_to_vector

from .rules    import RuleSet
from .state    import Color, GameState, Piece
from .topology import BoardTopology, Square


# classic chessboard palette (tweak freely — any manim colour spec works)
_LIGHT_TILE = "#E8D5B5"   # cream
_DARK_TILE  = "#8B6F47"   # walnut
_WHITE_FILL = "#FFFFFF"
_BLACK_FILL = "#2D2D2D"

#: surface-shader shading tuple (ambient, specular, gloss) — low specular
#: so the checker pattern doesn't get blown out by the key light
_TILE_SHADING = (0.25, 0.05, 0.2)

#: how far *above* the shell (along the outward normal) pieces/markers sit.
#: The shell itself *is* the visible board surface; pieces just need to
#: clear the z-buffer consistently.  Keep this small — at the silhouette
#: a larger lift makes pieces visibly float off the board edge.
_PIECE_LIFT = 0.03


# ---------------------------------------------------------------------------
#   Single tile
# ---------------------------------------------------------------------------

class ChessSquare(Polygon):
    """
    One board tile, positioned on the topology's surface.

    In ``solid`` mode (the default) these polygons are *invisible* — the
    checker pattern is drawn by the opaque :class:`~manimlib.Surface`
    shell instead.  The polygons persist as click-targets and
    coordinate anchors: :meth:`ChessBoard.tile` / ``.get_center()`` /
    the ray-pick loop in :mod:`.interactive` all address them.

    The polygon's vertex count depends on
    :attr:`BoardTopology.samples_per_edge` — flat boards use 4-vertex
    quads; cylinders and tori use denser sampling so the patch follows
    the surface (which matters for ``.get_center()`` accuracy on curved
    boards even when the polygon itself isn't drawn).
    """

    def __init__(self, topo: BoardTopology, sq: Square,
                 light: str, dark: str, *, visible: bool = True, **kwargs):
        verts = topo.square_corners(sq)
        super().__init__(
            *verts,
            fill_color=(light if topo.square_colour(sq) else dark),
            fill_opacity=(1.0 if visible else 0.0),
            stroke_color=BLACK,
            stroke_width=(0.5 if visible else 0.0),
            **kwargs,
        )
        self.square: Square = sq


# ---------------------------------------------------------------------------
#   Piece glyph
# ---------------------------------------------------------------------------

#: how tall a piece glyph is relative to one board unit
_PIECE_SCALE = 0.70


def _orient_frame(topo: BoardTopology, sq: Square, color: Color) -> np.ndarray:
    """
    Build a 3×3 rotation matrix whose columns map the canonical
    glyph axes (+x right, +y up, +z out-of-page) onto a local surface
    frame at ``sq``::

        +x → right-hand direction along the file axis
        +y → the piece's *forward* direction (toward the opponent)
        +z → surface normal

    For white, *forward* is increasing rank; for black it's decreasing
    rank, i.e. the two armies visibly face each other.  On the cylinder
    (ranks along the tube axis) this means white and black pawns point
    at each other along the tube rather than both facing the same
    arbitrary direction ``z_to_vector`` would have picked.
    """
    n   = topo.square_normal(sq)
    fwd = topo.square_forward(sq)
    if color is Color.BLACK:
        fwd = -fwd                       # black faces back toward white

    # Gram-Schmidt: project out the normal component so fwd lies in the
    # tangent plane even when the surface is curved.
    fwd = fwd - np.dot(fwd, n) * n
    norm = np.linalg.norm(fwd)
    fwd = fwd / norm if norm > 1e-12 else np.array([0.0, 1.0, 0.0])

    right = np.cross(fwd, n)
    return np.column_stack([right, fwd, n])


def _make_piece_mob(piece: Piece, topo: BoardTopology, sq: Square) -> Text:
    """
    Build a single-glyph :class:`~manimlib.Text` mobject for ``piece``,
    placed at the centre of ``sq`` and fully oriented so its *top*
    points toward the opponent and its *face* points along the surface
    normal.

    Glyphs are **stroke-only** (no fill).  VMobject fill rendering uses
    a signed-alpha winding trick that breaks under GL depth testing —
    and the two armies face opposite directions (see
    :func:`_orient_frame`), which flips the winding orientation for one
    side, so one army would render solid and the other hollow.  Stroke
    paths depth-test cleanly, and unicode chess glyphs are essentially
    line drawings anyway: a thick coloured outline reads as "white
    piece" or "black piece" just fine.
    """
    if piece.color is Color.WHITE:
        stroke = _WHITE_FILL
    else:
        stroke = _BLACK_FILL
    t = Text(
        piece.glyph,
        fill_opacity=0.0,
        stroke_color=stroke,
        stroke_width=4,
    )
    t.set_height(_PIECE_SCALE)
    # apply_depth_test on a VMobject zeroes anti_alias_width (haloing
    # against the z-buffer is the worst artefact).  Restoring a *small*
    # AA width after the fact softens the stroke edges without
    # introducing visible halos on a board-scale scene.
    t.apply_depth_test()
    t.set_anti_alias_width(0.5)
    _place_on_square(t, topo, sq, piece.color)
    return t


def _place_on_square(mob, topo: BoardTopology, sq: Square, color: Color) -> None:
    """Centre ``mob`` on ``sq`` with a full (right, forward, normal) frame."""
    centre = topo.square_centre(sq)
    normal = topo.square_normal(sq)
    mob.apply_matrix(_orient_frame(topo, sq, color))
    # nudge along the *outward* normal so the glyph sits above the solid
    # shell and wins the depth test
    mob.move_to(centre + _PIECE_LIFT * normal)


# ---------------------------------------------------------------------------
#   Opaque board shell
# ---------------------------------------------------------------------------

def _make_shell(topo: BoardTopology, light: str, dark: str) -> SGroup:
    """
    Build the board as an **opaque, depth-tested triangle mesh** with the
    checker pattern baked in.

    Why a ``Surface`` and not VMobject polygons?
    --------------------------------------------
    VMobject fills use a signed-alpha winding-number trick (positively and
    negatively oriented triangles that cancel via blend arithmetic — see
    ``quadratic_bezier/fill/frag.glsl``).  This is fundamentally
    incompatible with GL depth testing: the canceling triangles get
    z-rejected and the fill corrupts.  So polygon-tile fills can't
    self-occlude on a closed surface — you see through to the back of the
    cylinder.

    A :class:`~manimlib.Surface` renders as honest ``moderngl.TRIANGLES``
    with depth testing on by default.  Each square becomes its own small
    :class:`~manimlib.ParametricSurface` patch (sharp tile boundaries —
    no vertex-colour bleed across edges) and an :class:`~manimlib.SGroup`
    bundles them for single-call transforms.

    The pickable :class:`ChessSquare` polygons still exist — they're the
    click targets — but they're invisible (``fill_opacity=0``,
    ``stroke_width=0``) so the shell does all the actual drawing.
    """
    # each tile patch needs at least a 2×2 vertex grid; more for curved
    # boards so the per-tile patch visibly follows the surface
    spe = max(2, topo.samples_per_edge + 1)
    patches: list[ParametricSurface] = []
    for sq in topo.squares():
        f, r = sq
        colour = light if topo.square_colour(sq) else dark
        patch = ParametricSurface(
            lambda u, v: topo._embed(u, v),
            u_range=(float(f), float(f + 1)),
            v_range=(float(r), float(r + 1)),
            resolution=(spe, spe),
            color=colour,
            shading=_TILE_SHADING,
        )
        patch.set_opacity(1.0)
        patches.append(patch)
    return SGroup(*patches)


# ---------------------------------------------------------------------------
#   Full board
# ---------------------------------------------------------------------------

class ChessBoard(Group):
    """
    A rendered chessboard on an arbitrary surface.

    Parameters
    ----------
    topology:
        Any :class:`~.topology.BoardTopology` subclass.
    state:
        Initial :class:`~.state.GameState`.  If ``None``, a fresh state
        with the standard army is created.
    light_colour / dark_colour:
        Hex or named colours for the alternating tiles.
    scale:
        Uniform scale factor applied after construction (so piece glyph
        sizes remain proportional to tile sizes).
    solid:
        If true (default), inserts an opaque :class:`~manimlib.Surface`
        mesh just *inside* the tile skin and enables GL depth testing
        on all sub-mobjects.  Together these make the board properly
        occlude its own far side — on a cylinder you see only the front
        half of the tube, not through to the back.  Set ``False`` for a
        see-through "wireframe" look or when compositing the board with
        other mobjects that fight the depth buffer.

    Attributes
    ----------
    shell:
        Opaque :class:`~manimlib.ParametricSurface` backing, or ``None``
        if ``solid=False``.
    tiles:
        ``VGroup`` of :class:`ChessSquare`, indexable by
        ``(file, rank)`` via :attr:`tile_map`.
    pieces:
        ``VGroup`` of :class:`~manimlib.Text` glyphs, indexable via
        :attr:`piece_map`.
    highlights:
        ``VGroup`` reserved for temporary overlays (legal-move markers).
        Cleared by :meth:`clear_highlights`.

    Example
    -------
    >>> from manimlib import ThreeDScene, FadeIn
    >>> from manim_chess import ChessBoard, CylinderTopology
    >>>
    >>> class Demo(ThreeDScene):
    ...     def construct(self):
    ...         board = ChessBoard(CylinderTopology(8), scale=0.7)
    ...         self.play(FadeIn(board))

    Why ``Group`` not ``VGroup``?
    -----------------------------
    A :class:`~manimlib.VGroup` admits only VMobjects.  The opaque
    ``shell`` is a :class:`~manimlib.Surface` (triangle mesh, not
    bézier), so the board must be a plain :class:`~manimlib.Group`.  In
    practice every transform you'd apply to a VGroup (``FadeIn``,
    ``.scale()``, ``Rotating``) works identically on a ``Group``.
    """

    def __init__(self,
                 topology: BoardTopology,
                 state: Optional[GameState] = None,
                 *,
                 light_colour=_LIGHT_TILE,
                 dark_colour=_DARK_TILE,
                 scale: float = 0.6,
                 solid: bool = True):
        super().__init__()

        self.topology = topology
        self.state    = state if state is not None else GameState(topology)
        self._solid   = solid

        # --- tiles (click-targets; drawn only in non-solid mode) ------
        self.tile_map: Dict[Square, ChessSquare] = {}
        tile_list = []
        for sq in topology.squares():
            tile = ChessSquare(topology, sq, light_colour, dark_colour,
                               visible=not solid)
            self.tile_map[sq] = tile
            tile_list.append(tile)
        self.tiles = VGroup(*tile_list)

        # --- pieces ---------------------------------------------------
        self.piece_map: Dict[Square, Text] = {}
        piece_list = []
        for sq, piece in self.state.pieces.items():
            mob = _make_piece_mob(piece, topology, sq)
            self.piece_map[sq] = mob
            piece_list.append(mob)
        self.pieces = VGroup(*piece_list)

        # --- overlays -------------------------------------------------
        self.highlights = VGroup()

        # --- compose --------------------------------------------------
        # Solid mode: the checker-patterned shell *is* the visible board.
        # The (invisible) tile polygons go in next — they contribute
        # nothing visually but keep ``tile.get_center()`` transform-
        # coherent with the rest of the group.  Pieces and highlights
        # are depth-tested (set up per-glyph in ``_make_piece_mob`` so
        # promotion-spawned glyphs inherit it) so the shell occludes
        # those on the far side.
        if solid:
            self.shell = _make_shell(topology, light_colour, dark_colour)
            self.add(self.shell, self.tiles)
        else:
            self.shell = None
            self.add(self.tiles)
        self.add(self.pieces, self.highlights)

        self.scale(scale)
        self._scale = scale     # remember for later path construction

    # ------------------------------------------------------------------ access

    def tile(self, sq: Square) -> ChessSquare:
        return self.tile_map[sq]

    def piece_at(self, sq: Square) -> Optional[Text]:
        return self.piece_map.get(sq)

    # ------------------------------------------------------------------ paths

    def _piece_anchor(self, sq: Square) -> np.ndarray:
        """
        Where a piece on ``sq`` *actually sits* in the rendered scene —
        the tile centre lifted ``_PIECE_LIFT`` along the outward normal.

        This is the endpoint the movement path must hit so the piece
        doesn't sink into the opaque shell at the end of a slide.  The
        lift is scaled by :attr:`_scale` because the shell and the
        normal both got scaled along with the group.
        """
        centre = self.tile(sq).get_center()
        normal = self.topology.square_normal(sq)
        return centre + _PIECE_LIFT * self._scale * normal

    def _build_path(self, src: Square, dst: Square) -> ParametricCurve:
        """
        Construct a :class:`~manimlib.ParametricCurve` tracing the
        topologically-shortest movement from ``src`` to ``dst`` along the
        embedded surface.

        The curve is anchored to the *piece anchors* (tile centres lifted
        above the shell) so the piece clears the opaque surface at both
        endpoints and stays aligned even after the board has been scaled
        or shifted.
        """
        topo_path = self.topology.path_parametric(src, dst, lift=0.15)
        curve = ParametricCurve(
            lambda t: topo_path(t),
            t_range=(0.0, 1.0, 0.05),
        )
        # Pin both endpoints to the current (post-transform) piece
        # anchors via an affine fit.  We scale about the curve's start,
        # then shift — this exactly maps curve.start→anchor(src) and
        # (because the topology embedding is smooth and we only scale
        # isotropically) curve.end → anchor(dst) up to the cosine bump
        # which vanishes at t ∈ {0, 1}.
        p0, p1 = curve.get_start(), curve.get_end()
        q0 = self._piece_anchor(src)
        q1 = self._piece_anchor(dst)
        raw_len = np.linalg.norm(p1 - p0)
        tgt_len = np.linalg.norm(q1 - q0)
        if raw_len > 1e-9:
            curve.scale(tgt_len / raw_len, about_point=p0)
        curve.shift(q0 - curve.get_start())
        return curve

    # ----------------------------------------------------------------- moving

    def move_piece(self, src: Square, dst: Square,
                   *, run_time: float = 1.0) -> list:
        """
        Return the list of animations that visually play one half-move
        and *simultaneously* update the internal :attr:`state`.

        The returned list is ready for :meth:`Scene.play`::

            self.play(*board.move_piece((4, 1), (4, 3)))

        Composition of animations:

        * a :class:`~manimlib.MoveAlongPath` for the moving glyph,
        * optionally a :class:`~manimlib.FadeOut` for a captured glyph,
        * optionally a rook-shuffle animation for castling.
        """
        anims = []

        def slide(mob, src_sq, dst_sq, color):
            """MoveAlongPath + frame-delta re-orientation for one piece."""
            path = self._build_path(src_sq, dst_sq)
            anims.append(MoveAlongPath(mob, path, run_time=run_time))
            # On curved surfaces the local (right, forward, normal) frame
            # changes between squares.  Pre-rotate by R_dst · R_srcᵀ so
            # the glyph arrives correctly oriented — MoveAlongPath only
            # touches position, so the rotation is simply carried along.
            R_src = _orient_frame(self.topology, src_sq, color)
            R_dst = _orient_frame(self.topology, dst_sq, color)
            delta = R_dst @ R_src.T
            if not np.allclose(delta, np.eye(3), atol=1e-3):
                mob.apply_matrix(delta, about_point=mob.get_center())

        moving_piece = self.state.pieces[src]
        moving_mob   = self.piece_map.pop(src)
        slide(moving_mob, src, dst, moving_piece.color)

        # capture: fade out the victim
        victim = self.piece_map.pop(dst, None)
        if victim is not None:
            anims.append(FadeOut(victim, run_time=run_time * 0.6))
            self.pieces.remove(victim)

        # advance logical state (handles promotion=None fine;
        #  promotion piece swap is handled below)
        rec = self.state.apply(src, dst)

        # castling: also slide the rook (same colour as the king)
        if rec.castle_rook is not None:
            rf, rt = rec.castle_rook
            rook_mob = self.piece_map.pop(rf)
            slide(rook_mob, rf, rt, moving_piece.color)
            self.piece_map[rt] = rook_mob

        self.piece_map[dst] = moving_mob
        return anims

    # --------------------------------------------------------------- highlight

    def highlight_legal(self, origin: Square, rules: RuleSet) -> VGroup:
        """
        Add visual markers for every move the piece on ``origin`` can
        make under ``rules``.

        * quiet moves → small translucent dot,
        * captures    → red ring.

        Returns the overlay VGroup (also stored in :attr:`highlights`)
        so you can animate it yourself::

            marks = board.highlight_legal((4, 0), rules)
            self.play(FadeIn(marks))
        """
        self.clear_highlights()
        markers: list = []

        lift = _PIECE_LIFT * self._scale
        for cand in rules.moves_from(self.state, origin):
            centre = self.tile(cand.destination).get_center()
            if cand.capture is None:
                m = Dot(point=centre, radius=0.10 * self._scale,
                        fill_color=YELLOW, fill_opacity=0.85,
                        stroke_width=0)
            else:
                m = Dot(point=centre, radius=0.28 * self._scale,
                        fill_opacity=0,
                        stroke_color=RED, stroke_width=4)
            # align marker to surface normal so it lies flat on the tile
            normal = self.topology.square_normal(cand.destination)
            m.apply_matrix(z_to_vector(normal))
            # lift outward by the same margin as pieces so markers clear
            # the opaque shell
            m.move_to(centre + lift * normal)
            markers.append(m)

        self.highlights = VGroup(*markers)
        # depth-test so markers on the far side of a closed surface are
        # occluded by the shell (stroke-only / tiny-convex fills depth-
        # test safely, unlike the big tile polygons)
        if self._solid:
            self.highlights.apply_depth_test()
        # re-attach so it's part of the group hierarchy (keeps
        # transforms consistent)
        self.add(self.highlights)
        return self.highlights

    def clear_highlights(self) -> None:
        """Remove any currently shown legal-move overlays."""
        if len(self.highlights) > 0:
            self.remove(self.highlights)
            self.highlights = VGroup()
