"""
Shared fixtures: preset records + custom piece definitions.

The custom pieces here are the canonical test cases for the MovementAtom
interpreter. They're not arbitrary — each one stresses a different atom
feature:

  camel      — leap with non-knight offsets; basic custom leaper
  nightrider — SLIDE along knight directions; tests slide with exotic vectors
  archbishop — two atoms on one piece; tests compound
  berolina   — inverted pawn (move diag, capture straight); tests
               can: ["move"] vs can: ["capture"] separation +
               orientation transform on non-standard vectors
"""

from __future__ import annotations

import pytest

from chess_engine import (
    GameRecord,
    PieceDefinition,
    build_flat,
    build_cylinder,
    build_torus,
    standard_pieces,
)


# ---------------------------------------------------------------------------
#  Standard records — three topologies, one set of fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def flat8() -> GameRecord:
    return build_flat(8, 8)


@pytest.fixture
def cylinder8() -> GameRecord:
    return build_cylinder(8, 8)


@pytest.fixture
def torus8() -> GameRecord:
    return build_torus(8, 8)


@pytest.fixture(params=["flat", "cylinder", "torus"])
def any_topology(request) -> GameRecord:
    """Parametrized fixture — tests using this run once per topology."""
    builders = {"flat": build_flat, "cylinder": build_cylinder, "torus": build_torus}
    return builders[request.param](8, 8)


# ---------------------------------------------------------------------------
#  Custom pieces — each stresses one interpreter feature
# ---------------------------------------------------------------------------

def _piece(**kw) -> PieceDefinition:
    """Helper: fill required boilerplate so test code stays readable."""
    defaults = {
        "glyphs": {"white": "?", "black": "?"},
        "orientation": "none",
        "isRoyal": False,
    }
    defaults.update(kw)
    return PieceDefinition.model_validate(defaults)


@pytest.fixture
def camel() -> PieceDefinition:
    """(1,3) leaper. Longer reach than a knight; same pattern."""
    return _piece(
        id="C", name="Camel", value=3,
        movement=[{
            "kind": "leap",
            "vectors": [[1,3],[3,1],[3,-1],[1,-3],[-1,-3],[-3,-1],[-3,1],[-1,3]],
            "can": ["move", "capture"],
        }],
    )


@pytest.fixture
def nightrider() -> PieceDefinition:
    """Slides in knight directions. Exotic vectors for a slider —
    the interpreter must not assume slides are axis-aligned."""
    return _piece(
        id="NR", name="Nightrider", value=5,
        movement=[{
            "kind": "slide",
            "vectors": [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]],
            "range": None,
            "can": ["move", "capture"],
        }],
    )


@pytest.fixture
def archbishop() -> PieceDefinition:
    """Bishop + knight compound. Two atoms on one piece."""
    return _piece(
        id="A", name="Archbishop", value=7,
        movement=[
            {
                "kind": "slide",
                "vectors": [[1,1],[1,-1],[-1,1],[-1,-1]],
                "range": None,
                "can": ["move", "capture"],
            },
            {
                "kind": "leap",
                "vectors": [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]],
                "can": ["move", "capture"],
            },
        ],
    )


@pytest.fixture
def berolina() -> PieceDefinition:
    """Inverted pawn: MOVES diagonally, CAPTURES forward.
    Tests can: ["move"] vs can: ["capture"] separation with a
    forward-facing piece."""
    return _piece(
        id="BP", name="Berolina Pawn",
        orientation="forward", value=1,
        movement=[
            {"kind": "leap", "vectors": [[-1, 1], [1, 1]], "can": ["move"]},
            {"kind": "leap", "vectors": [[0, 1]], "can": ["capture"]},
        ],
        promotion={"rank": "last", "options": ["Q", "R", "B", "N"]},
    )


@pytest.fixture
def std_piece_defs() -> dict[str, PieceDefinition]:
    """id → def, for evaluation tests that need material values."""
    return {p.id: p for p in standard_pieces()}
