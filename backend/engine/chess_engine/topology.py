"""
Board topologies — the coordinate-wrapping layer.

Port of web/src/engine/topology.ts, but GAME LOGIC ONLY: no 3-D
embedding, no surface normals, no sagitta clearance. Rendering is the
frontend's problem. The backend cares about one thing: given a square
and a direction, where do you land?

Every topology overrides exactly two things:
  • _periodic  — (wrap_files, wrap_ranks)
  • _wrap(f,r) — canonicalise or reject a coordinate pair

step() and ray() are implemented once in the base and work for every
subclass. Adding a Klein bottle is one class, ~10 lines.

Rectangular-board generalisation (nf × nr) is essential — the TS
frontend already runs nf≠nr boards and the API must match.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Iterator

from .schemas import BoardDefinition, Square


class BoardTopology(ABC):
    """Coordinate space for a chess variant board."""

    def __init__(self, nf: int, nr: int | None = None) -> None:
        self.nf = nf
        self.nr = nr if nr is not None else nf
        if self.nf < 2 or self.nr < 2:
            raise ValueError(f"Board must be at least 2×2 (got {self.nf}×{self.nr})")

    # ---- abstract primitives -------------------------------------------
    id: str

    @property
    @abstractmethod
    def _periodic(self) -> tuple[bool, bool]: ...

    @abstractmethod
    def _wrap(self, f: int, r: int) -> Square | None:
        """Return canonical coords, or None if (f,r) is off-board."""

    # ---- derived properties --------------------------------------------

    @property
    def periodic(self) -> tuple[bool, bool]:
        """Read-only (wrap_files, wrap_ranks). Downstream code uses this
        to decide e.g. whether pawn promotion is possible (needs a
        non-periodic rank axis to have a 'last rank')."""
        return self._periodic

    # ---- game stepping -------------------------------------------------

    def squares(self) -> Iterator[Square]:
        for r in range(self.nr):
            for f in range(self.nf):
                yield (f, r)

    def step(self, sq: Square, df: int, dr: int) -> Square | None:
        """One hop of (df, dr). Returns None if off-board on a
        non-periodic axis."""
        return self._wrap(sq[0] + df, sq[1] + dr)

    def ray(
        self, sq: Square, df: int, dr: int, max_steps: int | None = None
    ) -> Iterator[Square]:
        """Walk (df, dr) from `sq` until an edge or self-return.

        The self-return check is what stops an infinite loop on a torus.
        The max_steps=nf*nr fallback is a safety cap — any ray on a
        rectangular torus cycles within nf*nr steps (you can't visit a
        square twice), so this default never truncates a real ray.
        """
        limit = max_steps if max_steps is not None else self.nf * self.nr
        cur = sq
        for _ in range(limit):
            nxt = self.step(cur, df, dr)
            if nxt is None or nxt == sq:
                return
            yield nxt
            cur = nxt


# ===========================================================================
#  Concrete topologies
# ===========================================================================


class FlatTopology(BoardTopology):
    id = "flat"
    _periodic = (False, False)

    def _wrap(self, f: int, r: int) -> Square | None:
        if 0 <= f < self.nf and 0 <= r < self.nr:
            return (f, r)
        return None


class CylinderTopology(BoardTopology):
    """Files wrap (left edge joins right edge), ranks don't."""
    id = "cylinder"
    _periodic = (True, False)

    def _wrap(self, f: int, r: int) -> Square | None:
        if 0 <= r < self.nr:
            return (f % self.nf, r)
        return None


class TorusTopology(BoardTopology):
    """Both axes wrap. No edges at all."""
    id = "torus"
    _periodic = (True, True)

    def _wrap(self, f: int, r: int) -> Square | None:
        return (f % self.nf, r % self.nr)


# ---------------------------------------------------------------------------
#  Factory
# ---------------------------------------------------------------------------

_TOPOS: dict[str, type[BoardTopology]] = {
    "flat": FlatTopology,
    "cylinder": CylinderTopology,
    "torus": TorusTopology,
}


def build_topology(board: BoardDefinition) -> BoardTopology:
    cls = _TOPOS.get(board.topology)
    if cls is None:
        raise ValueError(f"Unsupported topology: {board.topology}")
    nf = board.n
    nr = board.m if board.m is not None else board.n
    return cls(nf, nr)
