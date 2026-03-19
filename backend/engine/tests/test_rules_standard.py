"""Standard six pieces via MovementAtom — behavioural parity with FIDE.

The pieces here aren't hardcoded; they're interpreted from
standard_pieces.json like any custom piece. These tests verify the
interpreter reproduces standard chess when fed standard atoms.
"""

from chess_engine import (
    Color,
    PositionDefinition,
    build_flat,
    load_game_record,
    standard_pieces,
)
from chess_engine.rules import RuleSet
from chess_engine.state import apply_move, state_from_position
from chess_engine.topology import FlatTopology


def _flat_state(placements, turn="white"):
    topo = FlatTopology(8, 8)
    pos = PositionDefinition.model_validate({"turn": turn, "placements": placements})
    return topo, state_from_position(topo, pos)


def _ruleset():
    return RuleSet(standard_pieces())


def test_opening_has_20_moves():
    """The canonical smoke test. 16 pawn moves (8×2) + 4 knight moves."""
    loaded = load_game_record(build_flat(8, 8))
    moves = loaded.ruleset.legal_moves(loaded.state)
    assert len(moves) == 20


def test_knight_in_corner_has_2_moves():
    topo, state = _flat_state([
        {"square": [0, 0], "pieceTypeId": "N", "color": "white"},
        {"square": [4, 7], "pieceTypeId": "K", "color": "white"},
        {"square": [4, 0], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (0, 0))
    assert len(moves) == 2
    dests = {m.destination for m in moves}
    assert dests == {(1, 2), (2, 1)}


def test_rook_slides_until_blocked():
    """White rook on a1, white pawn on a4 → rook sees a2, a3, b1–h1."""
    topo, state = _flat_state([
        {"square": [0, 0], "pieceTypeId": "R", "color": "white"},
        {"square": [0, 3], "pieceTypeId": "P", "color": "white"},
        {"square": [4, 7], "pieceTypeId": "K", "color": "white"},
        {"square": [4, 0], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (0, 0))
    dests = {m.destination for m in moves}
    assert (0, 1) in dests and (0, 2) in dests
    assert (0, 3) not in dests  # own pawn blocks
    assert (0, 4) not in dests  # can't jump
    # Horizontal unblocked — but e1 has the black king, so the rook
    # can capture it (pseudo-legally; the legality filter is about
    # OWN king safety). Expect b1–d1 quiet + e1 capture.
    assert (1, 0) in dests and (3, 0) in dests
    assert (4, 0) in dests  # capture the black king (valid pseudo-move)


def test_rook_captures_and_stops():
    topo, state = _flat_state([
        {"square": [0, 0], "pieceTypeId": "R", "color": "white"},
        {"square": [0, 3], "pieceTypeId": "P", "color": "black"},
        {"square": [4, 7], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (0, 0))
    dests = {m.destination for m in moves}
    assert (0, 3) in dests  # capture enemy pawn
    assert (0, 4) not in dests  # but stop there
    # The capture candidate has .capture set.
    cap = next(m for m in moves if m.destination == (0, 3))
    assert cap.capture is not None
    assert cap.capture.type_id == "P"


def test_pawn_forward_only_on_move():
    """White pawn can't move forward into an enemy — that's a capture
    square for them, not a move square."""
    topo, state = _flat_state([
        {"square": [4, 1], "pieceTypeId": "P", "color": "white"},
        {"square": [4, 2], "pieceTypeId": "P", "color": "black"},  # blocker
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (4, 1))
    assert len(moves) == 0  # completely stuck


def test_pawn_double_push_requires_clear_path():
    """The `requiresEmpty: [[0,1]]` atom means e2-e4 needs e3 clear."""
    topo, state = _flat_state([
        {"square": [4, 1], "pieceTypeId": "P", "color": "white"},
        {"square": [4, 2], "pieceTypeId": "N", "color": "white"},  # e3 occupied
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (4, 1))
    dests = {m.destination for m in moves}
    # Single push blocked (e3 occupied), double push ALSO blocked
    # (requiresEmpty fails). Pawn is stuck.
    assert (4, 2) not in dests
    assert (4, 3) not in dests


def test_pawn_double_push_gated_on_initial_position():
    """Pawn that has moved can't double-push even if path is clear."""
    topo, state = _flat_state([
        {"square": [4, 2], "pieceTypeId": "P", "color": "white", "hasMoved": True},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (4, 2))
    dests = {m.destination for m in moves}
    assert (4, 3) in dests  # single push ok
    assert (4, 4) not in dests  # double push gated off


def test_pawn_orientation_black_faces_down():
    """Black pawn's (0,+1) atom becomes (0,-1) in board coords."""
    topo, state = _flat_state([
        {"square": [4, 6], "pieceTypeId": "P", "color": "black"},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ], turn="black")
    rs = _ruleset()
    moves = rs.moves_from(state, (4, 6))
    dests = {m.destination for m in moves}
    assert (4, 5) in dests  # single push DOWN
    assert (4, 4) in dests  # double push
    assert (4, 7) not in dests  # not up


def test_pawn_promotion_fans_out():
    """Pawn on 7th rank reaching 8th generates 4 candidates (Q/R/B/N)."""
    topo, state = _flat_state([
        {"square": [4, 6], "pieceTypeId": "P", "color": "white", "hasMoved": True},
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (4, 6))
    promos = {m.promotion for m in moves}
    assert promos == {"Q", "R", "B", "N"}
    # All to the same square
    assert all(m.destination == (4, 7) for m in moves)


def test_check_detection():
    """White king on e1, black rook on e8, nothing between → in check."""
    topo, state = _flat_state([
        {"square": [4, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [4, 7], "pieceTypeId": "R", "color": "black"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    assert rs.is_in_check(state, Color.WHITE) is True
    assert rs.is_in_check(state, Color.BLACK) is False


def test_move_that_leaves_in_check_is_filtered():
    """Pinned piece can't move off the pin line."""
    topo, state = _flat_state([
        {"square": [4, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [4, 1], "pieceTypeId": "N", "color": "white"},  # pinned
        {"square": [4, 7], "pieceTypeId": "R", "color": "black"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    moves = rs.moves_from(state, (4, 1))
    # Knight can't leave the e-file — every move exposes the king.
    # A knight CAN'T stay on the e-file (no (0,n) moves), so: 0 moves.
    assert moves == []


def test_checkmate():
    """Back-rank mate: black king on h8, white rook on a8, white king
    on g6. Black's only flight squares (g8, h7) are covered."""
    topo, state = _flat_state([
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
        {"square": [0, 7], "pieceTypeId": "R", "color": "white"},
        {"square": [6, 5], "pieceTypeId": "K", "color": "white"},
    ], turn="black")
    rs = _ruleset()
    assert rs.game_over(state) == "checkmate"


def test_stalemate():
    """King on a8, enemy queen on b6, enemy king on c6. King has no
    legal moves but isn't in check."""
    topo, state = _flat_state([
        {"square": [0, 7], "pieceTypeId": "K", "color": "black"},
        {"square": [1, 5], "pieceTypeId": "Q", "color": "white"},
        {"square": [2, 5], "pieceTypeId": "K", "color": "white"},
    ], turn="black")
    rs = _ruleset()
    assert rs.is_in_check(state, Color.BLACK) is False
    assert rs.game_over(state) == "stalemate"


def test_insufficient_material_kvk():
    topo, state = _flat_state([
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    assert rs.game_over(state) == "insufficient-material"


def test_insufficient_material_not_triggered_by_rook():
    topo, state = _flat_state([
        {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [1, 0], "pieceTypeId": "R", "color": "white"},
        {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
    ])
    rs = _ruleset()
    assert rs.game_over(state) is None  # K+R can mate
