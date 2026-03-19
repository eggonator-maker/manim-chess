"""Custom pieces via MovementAtom.

These are the tests that prove the interpreter works generically and
isn't just a dressed-up switch statement. Each test drops a custom
piece on an otherwise-empty board and verifies the generated move set
matches hand-computed expectations.
"""

from chess_engine import PositionDefinition, PieceDefinition, standard_pieces
from chess_engine.rules import RuleSet
from chess_engine.state import state_from_position
from chess_engine.topology import FlatTopology, CylinderTopology, TorusTopology


def _setup(topo, piece_def: PieceDefinition, placements, turn="white"):
    """Build a ruleset including both standard pieces (for kings) and
    the custom piece under test, then hydrate a position."""
    catalogue = standard_pieces() + [piece_def]
    rs = RuleSet(catalogue)
    pos = PositionDefinition.model_validate({"turn": turn, "placements": placements})
    state = state_from_position(topo, pos)
    return rs, state


# ---------------------------------------------------------------------------
#  Camel — basic custom leaper
# ---------------------------------------------------------------------------

def test_camel_from_centre(camel):
    """Camel in the centre of an 8×8 board: all 8 (1,3)-offsets land
    on-board, so 8 moves."""
    rs, state = _setup(FlatTopology(8), camel, [
        {"square": [4, 4], "pieceTypeId": "C", "color": "white"},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (4, 4))
    assert len(moves) == 8
    dests = {m.destination for m in moves}
    assert (5, 7) in dests  # (+1, +3)
    assert (7, 5) in dests  # (+3, +1)
    assert (1, 3) in dests  # (-3, -1)


def test_camel_near_edge(camel):
    """Camel on b2: four of its eight offsets fall off the board."""
    rs, state = _setup(FlatTopology(8), camel, [
        {"square": [1, 1], "pieceTypeId": "C", "color": "white"},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (1, 1))
    dests = {m.destination for m in moves}
    assert (2, 4) in dests  # (+1, +3) lands on c5
    assert (4, 2) in dests  # (+3, +1) lands on e3
    # (-3, *) and (*, -3) offsets fall off.
    assert all(d[0] >= 0 and d[1] >= 0 for d in dests)


# ---------------------------------------------------------------------------
#  Nightrider — slider with knight-shaped vectors
# ---------------------------------------------------------------------------

def test_nightrider_slides_in_knight_direction(nightrider):
    """Nightrider from d1 along (+1,+2): d1→e3→f5→g7. Four hops would
    be (8,9), off-board. So 3 squares in that direction."""
    rs, state = _setup(FlatTopology(8), nightrider, [
        {"square": [3, 0], "pieceTypeId": "NR", "color": "white"},
        {"square": [0, 7], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (3, 0))
    dests = {m.destination for m in moves}
    # (+1,+2) ray
    assert (4, 2) in dests
    assert (5, 4) in dests
    assert (6, 6) in dests
    # Blocked by edge after that.
    # (+2,+1) ray: (5,1), (7,2) — then off-board.
    assert (5, 1) in dests
    assert (7, 2) in dests


def test_nightrider_blocked_mid_slide(nightrider):
    """Like any slider, nightrider stops at a blocker."""
    rs, state = _setup(FlatTopology(8), nightrider, [
        {"square": [3, 0], "pieceTypeId": "NR", "color": "white"},
        {"square": [5, 4], "pieceTypeId": "P", "color": "white"},  # blocker on f5
        {"square": [0, 7], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (3, 0))
    dests = {m.destination for m in moves}
    assert (4, 2) in dests  # first hop ok
    assert (5, 4) not in dests  # own piece — can't land
    assert (6, 6) not in dests  # can't jump past


# ---------------------------------------------------------------------------
#  Archbishop — compound (two atoms)
# ---------------------------------------------------------------------------

def test_archbishop_is_bishop_plus_knight(archbishop):
    """Archbishop move set = bishop move set ∪ knight move set."""
    topo = FlatTopology(8)
    rs, state = _setup(topo, archbishop, [
        {"square": [3, 3], "pieceTypeId": "A", "color": "white"},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (3, 3))
    dests = {m.destination for m in moves}

    # Bishop-style moves (diagonal slides). d4 → a7, g7, a1, g1.
    assert (0, 6) in dests  # a7
    assert (6, 6) in dests  # g7
    # Knight-style moves.
    assert (4, 5) in dests  # e6
    assert (5, 4) in dests  # f5
    assert (1, 2) in dests  # b3

    # Rook-style moves should NOT be there — it's not a queen.
    assert (3, 7) not in dests  # d8
    assert (7, 3) not in dests  # h4


def test_archbishop_on_cylinder_wraps_diagonally(archbishop):
    """On a cylinder the bishop atom wraps the file axis. An archbishop
    on a1 sliding along (-1,+1) wraps to h2, g3, …"""
    topo = CylinderTopology(8, 8)
    rs, state = _setup(topo, archbishop, [
        {"square": [0, 0], "pieceTypeId": "A", "color": "white"},
        {"square": [4, 7], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 0], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (0, 0))
    dests = {m.destination for m in moves}
    # (-1, +1) from a1 wraps to h2 on a cylinder.
    assert (7, 1) in dests
    # Knight atom also wraps: (-1, +2) from a1 → h3.
    assert (7, 2) in dests


# ---------------------------------------------------------------------------
#  Berolina pawn — can: ["move"] vs can: ["capture"] separation
# ---------------------------------------------------------------------------

def test_berolina_moves_diagonal_captures_forward(berolina):
    """Berolina pawn is the inverse of a normal pawn: MOVES diagonally,
    CAPTURES straight. Tests that can: ["move"] and can: ["capture"]
    are honoured independently."""
    rs, state = _setup(FlatTopology(8), berolina, [
        {"square": [3, 3], "pieceTypeId": "BP", "color": "white", "hasMoved": True},
        {"square": [3, 4], "pieceTypeId": "P", "color": "black"},  # enemy straight ahead
        {"square": [4, 4], "pieceTypeId": "P", "color": "black"},  # enemy on diagonal
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (3, 3))
    dests = {(m.destination, m.capture is not None) for m in moves}

    # Straight ahead: capture allowed, move not — so it CAN capture d5.
    assert ((3, 4), True) in dests

    # Diagonal right: occupied by enemy. Berolina's diag atom is
    # move-only, so it CANNOT capture e5. That square is inaccessible.
    assert ((4, 4), True) not in dests
    assert ((4, 4), False) not in dests

    # Diagonal left (c5): empty, move-only atom allows it.
    assert ((2, 4), False) in dests


def test_berolina_black_orientation(berolina):
    """Black berolina faces down: diagonals are (-1,-1)/(+1,-1),
    capture is (0,-1)."""
    rs, state = _setup(FlatTopology(8), berolina, [
        {"square": [3, 4], "pieceTypeId": "BP", "color": "black", "hasMoved": True},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ], turn="black")
    moves = rs.moves_from(state, (3, 4))
    dests = {m.destination for m in moves}
    assert (2, 3) in dests  # diag move, oriented down
    assert (4, 3) in dests
    assert (3, 3) not in dests  # straight — capture-only, nothing to capture


# ---------------------------------------------------------------------------
#  Topology × custom piece interaction
# ---------------------------------------------------------------------------

def test_camel_on_torus_wraps(camel):
    """Every offset wraps on a torus — camel always has 8 moves."""
    rs, state = _setup(TorusTopology(8), camel, [
        {"square": [0, 0], "pieceTypeId": "C", "color": "white"},
        # Kings must be non-adjacent (including through the wrap) or
        # the side-to-move is in check and the camel has zero legal moves.
        {"square": [2, 2], "pieceTypeId": "K", "color": "white"},
        {"square": [6, 6], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (0, 0))
    assert len(moves) == 8
    # (-1,-3) from (0,0) on an 8-torus → (7,5)
    dests = {m.destination for m in moves}
    assert (7, 5) in dests


def test_no_promotion_on_torus(berolina):
    """Torus has no rank boundary → promotion: {rank: "last"} is a no-op."""
    rs, state = _setup(TorusTopology(8), berolina, [
        # Berolina on rank 7 facing +rank — would promote on a flat board
        # if it could reach rank 7 via move, but on a torus it just wraps.
        {"square": [3, 7], "pieceTypeId": "BP", "color": "white", "hasMoved": True},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [5, 5], "pieceTypeId": "K", "color": "black"},
    ])
    moves = rs.moves_from(state, (3, 7))
    # Diagonal moves wrap to rank 0 — and no promotion candidates.
    assert all(m.promotion is None for m in moves)
    dests = {m.destination for m in moves}
    assert (2, 0) in dests  # wrapped!
    assert (4, 0) in dests
