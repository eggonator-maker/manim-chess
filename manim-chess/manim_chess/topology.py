"""
Board topologies — the *only* place that knows how a chessboard is embedded
in 3-space and how square adjacency/wrapping works.

Every topology subclass only overrides three small, purely-mathematical
primitives:

    * ``_wrap(f, r)``          — canonicalise (or reject) a file/rank pair
    * ``_embed(u, v)``         — map a *continuous* (u, v) ∈ [0, n] × [0, n]
                                  coordinate to a 3-D point
    * ``_periodic``            — (wrap_files, wrap_ranks) tuple

Everything else — square corner generation, shortest-path interpolation,
ray casting for sliding pieces — is implemented once in the base class.
Adding a Möbius or Klein-bottle board therefore requires ~15 lines.

Coordinate conventions
----------------------
* ``(file, rank)`` are **0-indexed integers** in ``range(n)``.
* ``file`` increases left→right (a, b, c, …).
* ``rank`` increases towards the opponent (white's back rank is ``rank = 0``).
* The continuous embedding domain is ``[0, n] × [0, n]``;
  square ``(f, r)`` occupies the patch ``[f, f+1] × [r, r+1]`` and its
  *centre* is at ``(f + 0.5, r + 0.5)``.
"""

from __future__ import annotations

import math
from abc import ABC, abstractmethod
from typing import Iterator, Optional, Tuple

import numpy as np

# ---------------------------------------------------------------------------
#   type aliases
# ---------------------------------------------------------------------------
Square = Tuple[int, int]       # (file, rank)
Vec3   = np.ndarray            # shape (3,)


# ---------------------------------------------------------------------------
#   Base class
# ---------------------------------------------------------------------------
class BoardTopology(ABC):
    """
    Abstract board geometry.

    A concrete subclass is fully specified by:

    1.  How out-of-range coordinates wrap (or don't) — ``_wrap``.
    2.  How the continuous ``[0, n]²`` patch maps into ℝ³ — ``_embed``.
    3.  Which axes are periodic — ``_periodic``.

    All game-logic (stepping, ray-casting, shortest paths) and all
    rendering helpers (square corners, piece placement) live here so they
    need **not** be re-implemented for each topology.
    """

    #: how finely to sample each polygon edge when rendering curved patches
    #: (1 → four-vertex quad, fine for flat boards;
    #:  larger → smooth patches that follow the surface curvature)
    samples_per_edge: int = 1

    #: subclasses set this to indicate which axes wrap
    _periodic: tuple[bool, bool] = (False, False)

    #: sign of ``cross(∂u, ∂v)`` relative to the *outward* surface normal.
    #:
    #: Whether the cross product of the embedding's partial derivatives
    #: points outward or inward depends on the parameterisation's
    #: handedness — a cylinder wound clockwise (in the u-increasing
    #: direction) when viewed from one end has an inward-pointing cross
    #: product.  Rather than constrain every ``_embed`` to be wound a
    #: particular way, each subclass just declares which way its normal
    #: points and :meth:`square_normal` corrects the sign.  Set to
    #: ``-1`` if pieces appear sunk into the surface or the opaque shell
    #: covers the front tiles instead of the back.
    _normal_sign: int = 1

    # ------------------------------------------------------------------ init

    def __init__(self, n: int = 8):
        if n < 2:
            raise ValueError("Board size must be at least 2")
        self.n = n

    # ------------------------------------------------------------- iteration

    def squares(self) -> Iterator[Square]:
        """Yield every ``(file, rank)`` pair once."""
        for r in range(self.n):
            for f in range(self.n):
                yield (f, r)

    # ---------------------------------------------------------------- colour

    def square_colour(self, sq: Square) -> int:
        """0 = dark, 1 = light (standard chess convention: a1 is dark)."""
        f, r = sq
        return (f + r) & 1

    # ----------------------------------------------------- abstract: wrapping

    @abstractmethod
    def _wrap(self, f: int, r: int) -> Optional[Square]:
        """
        Canonicalise a raw (possibly out-of-range) coordinate pair.

        Return ``None`` if the coordinate is off-board for this topology.
        """

    # ----------------------------------------------------- abstract: embedding

    @abstractmethod
    def _embed(self, u: float, v: float) -> Vec3:
        """
        Map a *continuous* coordinate ``(u, v) ∈ [0, n]²`` to a 3-D point.

        ``u`` corresponds to the file axis, ``v`` to the rank axis.
        The mapping must be C¹ so that sampled paths look smooth.
        """

    # ====================================================================== #
    #   Derived helpers — implemented once, work for every topology           #
    # ====================================================================== #

    # ---------------------------------------------------------- game stepping

    def step(self, sq: Square, df: int, dr: int) -> Optional[Square]:
        """
        Move one *step* of size ``(df, dr)`` from ``sq``.

        The step respects the topology's wrapping rules.  Returns ``None``
        if the resulting position is off-board (e.g. walking off the edge
        of a flat or cylindrical board along a non-periodic axis).

        Used both by :mod:`manim_chess.rules` to generate legal moves and
        by :meth:`shortest_delta` to compute movement paths.
        """
        f, r = sq
        return self._wrap(f + df, r + dr)

    def ray(self, sq: Square, df: int, dr: int, max_steps: int | None = None
            ) -> Iterator[Square]:
        """
        Yield squares along a ray ``(df, dr)`` until an edge (or ``max_steps``)
        is reached.  Never yields the starting square.

        On periodic topologies, ``max_steps`` defaults to ``n - 1`` so that
        a sliding piece cannot loop back onto itself.
        """
        limit = max_steps if max_steps is not None else (self.n - 1)
        cur = sq
        for _ in range(limit):
            nxt = self.step(cur, df, dr)
            if nxt is None or nxt == sq:
                return
            yield nxt
            cur = nxt

    # ----------------------------------------------------- rendering: corners

    def square_corners(self, sq: Square) -> np.ndarray:
        """
        Return a ``(4 * samples_per_edge, 3)`` array of vertices tracing
        the boundary of square ``sq`` on the embedded surface,
        counter-clockwise.

        With ``samples_per_edge == 1`` this is an ordinary quad; curved
        topologies bump the sample count so the patch visibly follows the
        surface.
        """
        f, r = sq
        s = self.samples_per_edge
        # parameter values along each edge (exclude the second endpoint to
        # avoid double-counting shared corners)
        ts = np.linspace(0.0, 1.0, s, endpoint=False)

        # walk CCW:  bottom  →  right  →  top  →  left
        edges = [
            ((f,     r    ), ( 1.0,  0.0)),   # bottom
            ((f + 1, r    ), ( 0.0,  1.0)),   # right
            ((f + 1, r + 1), (-1.0,  0.0)),   # top
            ((f,     r + 1), ( 0.0, -1.0)),   # left
        ]

        pts: list[Vec3] = []
        for (u0, v0), (du, dv) in edges:
            for t in ts:
                pts.append(self._embed(u0 + t * du, v0 + t * dv))
        return np.array(pts)

    def square_centre(self, sq: Square) -> Vec3:
        """3-D position of the *centre* of a square (where pieces live)."""
        f, r = sq
        return self._embed(f + 0.5, r + 0.5)

    def square_normal(self, sq: Square) -> Vec3:
        """
        Outward-pointing unit surface normal at the square centre.

        Computed by finite-differencing the embedding, then corrected
        by :attr:`_normal_sign` so "outward" is always the side pieces
        sit on regardless of parameterisation chirality.
        """
        f, r = sq
        return self.normal_at(f + 0.5, r + 0.5)

    def normal_at(self, u: float, v: float) -> Vec3:
        """
        Outward-pointing unit surface normal at a *continuous* ``(u, v)``.

        Exposed separately from :meth:`square_normal` so the renderer
        can build an opaque shell mesh at arbitrary sample points, not
        just square centres.
        """
        eps = 1e-4
        du = self._embed(u + eps, v) - self._embed(u - eps, v)
        dv = self._embed(u, v + eps) - self._embed(u, v - eps)
        n = np.cross(du, dv) * self._normal_sign
        norm = np.linalg.norm(n)
        return n / norm if norm > 1e-12 else np.array([0.0, 0.0, 1.0])

    def square_forward(self, sq: Square) -> Vec3:
        """
        Unit tangent in the direction of **increasing rank** at ``sq``.

        This is the direction pawns advance (for white).  Used together
        with :meth:`square_normal` to build a full orientation frame so
        pieces face toward the opponent rather than an arbitrary
        in-plane direction.
        """
        f, r = sq
        u0, v0 = f + 0.5, r + 0.5
        eps = 1e-4
        dv = self._embed(u0, v0 + eps) - self._embed(u0, v0 - eps)
        norm = np.linalg.norm(dv)
        return dv / norm if norm > 1e-12 else np.array([0.0, 1.0, 0.0])

    # ------------------------------------------------------ rendering: paths

    def shortest_delta(self, src: Square, dst: Square) -> tuple[float, float]:
        """
        Return the (possibly wrapped) displacement ``(du, dv)`` from
        ``src`` centre to ``dst`` centre that has *minimum Euclidean
        length* in the ``(u, v)`` domain.

        For periodic axes, the wrap that shortens the path is chosen.
        This is what gives piece animations the correct "round-the-back"
        movement on cylinders and tori.
        """
        (f0, r0), (f1, r1) = src, dst
        du = (f1 - f0)
        dv = (r1 - r0)
        n = self.n
        if self._periodic[0]:
            du = ((du + n / 2) % n) - n / 2   # wrap into (-n/2, n/2]
        if self._periodic[1]:
            dv = ((dv + n / 2) % n) - n / 2
        return float(du), float(dv)

    def path_parametric(self, src: Square, dst: Square, lift: float = 0.15
                        ) -> callable:
        """
        Return a *callable* ``t ↦ ℝ³`` (``t ∈ [0, 1]``) tracing the
        topologically-shortest movement from ``src`` to ``dst`` along the
        surface.

        ``lift`` adds a small cosine-shaped bump along the surface normal,
        so pieces arc over instead of sliding through each other.
        The returned callable is ready to feed into
        :class:`manimlib.ParametricCurve`.
        """
        du, dv = self.shortest_delta(src, dst)
        u0 = src[0] + 0.5
        v0 = src[1] + 0.5

        def point(t: float) -> Vec3:
            p = self._embed(u0 + t * du, v0 + t * dv)
            # cosine bump: zero at endpoints, maximal at t = 0.5
            h = lift * math.sin(math.pi * t)
            n = self.square_normal(src)   # normal varies slowly — src is fine
            return p + h * n

        return point


# ---------------------------------------------------------------------------
#   Concrete topologies
# ---------------------------------------------------------------------------

class FlatTopology(BoardTopology):
    """
    Ordinary chessboard: no wrapping, flat embedding in the z = 0 plane.

    The board is centred on the origin and spans ``[-n/2, n/2]`` on each
    axis, so a standard 8×8 board fills ``[-4, 4]²``.
    """

    _periodic = (False, False)
    samples_per_edge = 1   # flat quads are exact

    def _wrap(self, f: int, r: int) -> Optional[Square]:
        if 0 <= f < self.n and 0 <= r < self.n:
            return (f, r)
        return None

    def _embed(self, u: float, v: float) -> Vec3:
        half = self.n / 2.0
        return np.array([u - half, v - half, 0.0])


class CylinderTopology(BoardTopology):
    """
    Cylindrical chessboard: **files wrap**, ranks do not.

    The board is wrapped around a cylinder of radius ``n / (2π)`` so that
    one full loop of files is exactly ``n`` units of arc length — this
    keeps squares visually (roughly) square.  The cylinder axis is the
    world y-axis; rank increases along +y.

    .. note::
       When rendering, use :class:`~manimlib.ThreeDScene` so depth-testing
       hides the back of the cylinder.
    """

    _periodic = (True, False)
    _normal_sign = -1      # this winding puts cross(∂u,∂v) toward the axis
    samples_per_edge = 4   # curved along the file direction

    def __init__(self, n: int = 8, radius: float | None = None):
        super().__init__(n)
        self.radius = radius if radius is not None else n / (2 * math.pi)

    def _wrap(self, f: int, r: int) -> Optional[Square]:
        if 0 <= r < self.n:
            return (f % self.n, r)
        return None

    def _embed(self, u: float, v: float) -> Vec3:
        theta = 2 * math.pi * u / self.n
        half = self.n / 2.0
        return np.array([
            self.radius * math.cos(theta),
            v - half,
            self.radius * math.sin(theta),
        ])


class TorusTopology(BoardTopology):
    """
    Toroidal chessboard: **both files and ranks wrap**.

    * ``R`` — major radius (distance from torus centre to tube centre).
    * ``r`` — minor radius (tube radius).

    Files parameterise the *poloidal* direction (around the tube);
    ranks parameterise the *toroidal* direction (around the hole).

    Defaults are chosen so that the poloidal circumference roughly equals
    ``n`` units, keeping squares reasonably proportioned.
    """

    _periodic = (True, True)
    _normal_sign = -1      # poloidal winding is inward-handed
    samples_per_edge = 3   # curved in both directions

    def __init__(self, n: int = 8, R: float | None = None, r: float | None = None):
        super().__init__(n)
        self.r = r if r is not None else n / (2 * math.pi)        # tube radius
        self.R = R if R is not None else 2.2 * self.r             # major radius

    def _wrap(self, f: int, r: int) -> Optional[Square]:
        return (f % self.n, r % self.n)

    def _embed(self, u: float, v: float) -> Vec3:
        phi   = 2 * math.pi * u / self.n   # poloidal angle   (files)
        theta = 2 * math.pi * v / self.n   # toroidal angle   (ranks)
        ring = self.R + self.r * math.cos(phi)
        return np.array([
            ring * math.cos(theta),
            ring * math.sin(theta),
            self.r * math.sin(phi),
        ])


# ---------------------------------------------------------------------------
#   Extension template
# ---------------------------------------------------------------------------
#
#   Adding a new topology (e.g. a Möbius strip) requires only:
#
#       class MobiusTopology(BoardTopology):
#           _periodic = (True, False)
#           _normal_sign = -1          # ← set to -1 if pieces appear sunk into
#                                      #   the surface (i.e. your ∂u×∂v points
#                                      #   inward for this parameterisation)
#           samples_per_edge = 4
#
#           def _wrap(self, f, r):
#               wraps = f // self.n
#               f %= self.n
#               if wraps % 2:                # odd wraps flip the rank
#                   r = self.n - 1 - r
#               return (f, r) if 0 <= r < self.n else None
#
#           def _embed(self, u, v):
#               theta = 2 * math.pi * u / self.n
#               w = (v - self.n / 2) * 0.3
#               twist = theta / 2
#               R = 2.0
#               return np.array([
#                   (R + w * math.cos(twist)) * math.cos(theta),
#                   (R + w * math.cos(twist)) * math.sin(theta),
#                    w * math.sin(twist),
#               ])
#
#   Everything else — rendering, path-finding, rule generation — is inherited.
