"""
Preset factories — shortcuts for building common GameRecords.

These are convenience builders for tests, standalone scripts, and the
"New Game" flow. A torus game with a custom ruleset doesn't use these;
it passes its own GameRecord to the API.
"""

from __future__ import annotations

import json
from pathlib import Path

from ..schemas import BoardDefinition, GameRecord, PieceDefinition, PositionDefinition
from ..state import standard_start_position

_STD_PIECES_PATH = Path(__file__).parent / "standard_pieces.json"


def standard_pieces() -> list[PieceDefinition]:
    """The six FIDE pieces, with MovementAtoms filled in. The atoms are
    the reference encoding — if the interpreter doesn't reproduce
    standard chess from these, it's broken."""
    raw = json.loads(_STD_PIECES_PATH.read_text())
    return [PieceDefinition.model_validate(d) for d in raw]


def _build(
    topo: str,
    nf: int,
    nr: int,
    name: str,
    *,
    slider_range_overrides: dict[str, int] | None = None,
    pieces: list[PieceDefinition] | None = None,
    start: PositionDefinition | None = None,
) -> GameRecord:
    return GameRecord(
        board=BoardDefinition(
            name=name,
            topology=topo,
            n=nf,
            m=nr,
            slider_range_overrides=slider_range_overrides,
        ),
        pieces=pieces if pieces is not None else standard_pieces(),
        start=start if start is not None else standard_start_position(nf, nr),
        moves=[],
    )


def build_flat(nf: int = 8, nr: int | None = None, **kw) -> GameRecord:
    nr = nr if nr is not None else nf
    return _build("flat", nf, nr, f"Flat {nf}×{nr}", **kw)


def build_cylinder(nf: int = 8, nr: int | None = None, **kw) -> GameRecord:
    nr = nr if nr is not None else nf
    # Cap sliders so a rook on file a doesn't instantly sweep the whole
    # board by wrapping. The frontend uses the same default.
    overrides = kw.pop("slider_range_overrides", None) or {"R": 4, "B": 4, "Q": 4}
    return _build(
        "cylinder", nf, nr, f"Cylinder {nf}×{nr}",
        slider_range_overrides=overrides, **kw,
    )


def build_torus(nf: int = 8, nr: int | None = None, **kw) -> GameRecord:
    nr = nr if nr is not None else nf
    overrides = kw.pop("slider_range_overrides", None) or {"R": 4, "B": 4, "Q": 4}
    # Torus needs inset — rank 0 and rank nr−1 are adjacent through the
    # wrap, so the default position has mutually-attacking kings. inset=1
    # leaves two empty ranks on the wrap side.
    start = kw.pop("start", None)
    if start is None:
        start = standard_start_position(nf, nr, inset=1)
    return _build(
        "torus", nf, nr, f"Torus {nf}×{nr}",
        slider_range_overrides=overrides, start=start, **kw,
    )
