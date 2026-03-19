"""
Evaluation pipeline tests.

These tests verify the FULL evaluation chain — not just "does material
counting arithmetic work" but "does evaluate_history() correctly walk a
game from start to finish, on every topology, with custom pieces, and
produce a coherent curve with check/game-over flags".

Test structure
--------------
Each test builds a concrete game (topology + ruleset + moves), loads it
via the real load_game_record() path, then calls evaluate_history() and
hand-verifies the resulting curve. That's the same path the worker
takes:
  DB row → GameRecord.model_validate_json → load_game_record → evaluate_history

Three axes of coverage:
  1. Topology     — flat, cylinder, torus (each has different capture
                    patterns; a rook wrapping on a cylinder can capture
                    pieces a flat rook can't reach)
  2. Ruleset      — standard pieces + custom pieces with explicit .value
  3. Game shape   — opening (equal material), post-capture, promotion,
                    endgame with game_over set
"""

import pytest

from chess_engine import (
    Color,
    PieceDefinition,
    PositionDefinition,
    build_flat,
    build_cylinder,
    build_torus,
    evaluate_history,
    load_game_record,
    material_balance,
    piece_value,
    standard_pieces,
)
from chess_engine.state import state_from_position
from chess_engine.topology import FlatTopology


# ===========================================================================
#  piece_value — the building block
# ===========================================================================

def test_standard_piece_values(std_piece_defs):
    assert piece_value("P", std_piece_defs) == 1
    assert piece_value("N", std_piece_defs) == 3
    assert piece_value("B", std_piece_defs) == 3
    assert piece_value("R", std_piece_defs) == 5
    assert piece_value("Q", std_piece_defs) == 9
    assert piece_value("K", std_piece_defs) == 0  # royal — doesn't count


def test_custom_piece_value_explicit(archbishop, std_piece_defs):
    """Archbishop fixture carries value=7; piece_value should honour it."""
    defs = dict(std_piece_defs)
    defs["A"] = archbishop
    assert piece_value("A", defs) == 7


def test_custom_piece_value_fallback(std_piece_defs):
    """Piece with no .value and unknown id → fallback of 6."""
    assert piece_value("XYZ", std_piece_defs) == 6


# ===========================================================================
#  material_balance — single position
# ===========================================================================

def test_balance_starting_position_is_zero(std_piece_defs):
    """Symmetric opening → 0 material, symmetric breakdown."""
    topo = FlatTopology(8, 8)
    from chess_engine.state import standard_start_position
    state = state_from_position(topo, standard_start_position(8, 8))
    total, breakdown = material_balance(state, std_piece_defs)
    assert total == 0
    # Net count of each type is 0 (both sides have the same).
    for type_id, net in breakdown.items():
        assert net == 0, f"type {type_id} has net count {net}"


def test_balance_white_up_a_rook(std_piece_defs):
    topo = FlatTopology(8, 8)
    pos = PositionDefinition.model_validate({
        "turn": "white",
        "placements": [
            {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
            {"square": [1, 0], "pieceTypeId": "R", "color": "white"},
            {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
        ],
    })
    state = state_from_position(topo, pos)
    total, breakdown = material_balance(state, std_piece_defs)
    assert total == 5
    assert breakdown["R"] == 1


def test_balance_with_custom_piece(archbishop, std_piece_defs):
    """Black has an archbishop (value 7) → balance -7."""
    defs = dict(std_piece_defs)
    defs["A"] = archbishop
    topo = FlatTopology(8, 8)
    pos = PositionDefinition.model_validate({
        "turn": "white",
        "placements": [
            {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
            {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
            {"square": [4, 4], "pieceTypeId": "A", "color": "black"},
        ],
    })
    state = state_from_position(topo, pos)
    total, _ = material_balance(state, defs)
    assert total == -7


# ===========================================================================
#  evaluate_history — THE PIPELINE
#
#  This is the function the worker calls. Each test here:
#    1. Builds a GameRecord (like what's in the DB)
#    2. Loads it via load_game_record (what the worker does)
#    3. Calls evaluate_history (what the worker does)
#    4. Verifies the curve matches hand-computed expectations
# ===========================================================================

class TestEvaluateHistoryFlatStandard:
    """Standard 8×8, standard pieces — the baseline."""

    def test_empty_game_one_entry(self, flat8):
        """No moves → curve has exactly one entry at ply 0."""
        loaded = load_game_record(flat8)
        curve = evaluate_history(loaded)
        assert len(curve) == 1
        e = curve[0]
        assert e.ply == 0
        assert e.uci is None
        assert e.material == 0
        assert e.in_check is False
        assert e.game_over is None

    def test_quiet_moves_stay_at_zero(self, flat8):
        """e4, e5, Nf3, Nc6 — no captures, material stays flat at 0."""
        flat8.moves.extend(["e2e4", "e7e5", "g1f3", "b8c6"])
        loaded = load_game_record(flat8)
        curve = evaluate_history(loaded)

        assert len(curve) == 5  # ply 0 + 4 moves
        assert all(e.material == 0 for e in curve)
        # UCI tags are correct.
        assert curve[0].uci is None
        assert curve[1].uci == "e2e4"
        assert curve[4].uci == "b8c6"
        # Nobody's in check.
        assert all(not e.in_check for e in curve)

    def test_capture_shifts_balance(self, flat8):
        """e4, d5, exd5 — white captures a pawn → material +1 at ply 3."""
        flat8.moves.extend(["e2e4", "d7d5", "e4d5"])
        loaded = load_game_record(flat8)
        curve = evaluate_history(loaded)

        assert [e.material for e in curve] == [0, 0, 0, 1]
        # Breakdown shows the pawn imbalance.
        assert curve[3].per_piece["P"] == 1

    def test_trade_returns_to_zero(self, flat8):
        """e4, d5, exd5, Qxd5 — pawn for pawn, balance back to 0."""
        flat8.moves.extend(["e2e4", "d7d5", "e4d5", "d8d5"])
        loaded = load_game_record(flat8)
        curve = evaluate_history(loaded)

        assert [e.material for e in curve] == [0, 0, 0, 1, 0]

    def test_promotion_changes_material(self, flat8):
        """Promoted pawn counts as a queen. Build a position one step
        from promotion, push, verify +8 swing (Q=9 minus P=1)."""
        # Custom start: white pawn on e7, kings far apart.
        record = build_flat(8, 8, start=PositionDefinition.model_validate({
            "turn": "white",
            "placements": [
                {"square": [4, 6], "pieceTypeId": "P", "color": "white", "hasMoved": True},
                {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
                {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
            ],
        }))
        record.moves.append("e7e8q")
        loaded = load_game_record(record)
        curve = evaluate_history(loaded)

        # Ply 0: P=1 → material +1. Ply 1: Q=9 → material +9.
        assert curve[0].material == 1
        assert curve[1].material == 9
        assert curve[1].per_piece.get("Q", 0) == 1
        assert curve[1].per_piece.get("P", 0) == 0  # pawn gone

    def test_in_check_flag_set_correctly(self, flat8):
        """e4 e5 f3?? Qh4+ — queen checks via the h4–e1 diagonal (f2
        was vacated by f2-f3).

        The eval curve's in_check refers to the side TO MOVE at that
        position. After ply 4 it's white's turn and white is in check.
        """
        flat8.moves.extend(["e2e4", "e7e5", "f2f3", "d8h4"])
        loaded = load_game_record(flat8)
        curve = evaluate_history(loaded)

        # First four entries: nobody in check.
        assert not any(e.in_check for e in curve[:4])
        # Ply 4: white to move, white is in check.
        assert curve[4].in_check is True

    def test_game_over_flag_on_checkmate(self):
        """Back-rank mate. The final entry's game_over is "checkmate"."""
        record = build_flat(8, 8, start=PositionDefinition.model_validate({
            "turn": "white",
            "placements": [
                {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
                {"square": [0, 0], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                {"square": [6, 5], "pieceTypeId": "K", "color": "white"},
            ],
        }))
        record.moves.append("a1a8")  # Ra8#
        loaded = load_game_record(record)
        curve = evaluate_history(loaded)

        assert curve[0].game_over is None
        assert curve[1].game_over == "checkmate"
        assert curve[1].in_check is True


class TestEvaluateHistoryCylinder:
    """Cylinder 8×8 — wrapping captures.

    The topology changes what moves are possible, which means the move
    SEQUENCE that produces a given material curve is different. The eval
    function doesn't know or care about topology directly — but it calls
    loaded.ruleset.is_in_check, which walks topology-wrapped attacks, so
    a rook giving check BY WRAPPING is detected.
    """

    def test_wrapping_capture(self):
        """White rook on a4, black pawn on h4. On a cylinder, Rxh4 is
        legal (wrap file a→h). On flat it wouldn't be — so this test
        proves the eval pipeline honours topology.

        Slider caps are disabled for this test — cylinder defaults cap
        rooks at 4 which wouldn't reach h4 via the wrap direction.
        """
        record = build_cylinder(
            8, 8,
            slider_range_overrides={},  # uncap sliders
            start=PositionDefinition.model_validate({
                "turn": "white",
                "placements": [
                    {"square": [0, 3], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                    {"square": [7, 3], "pieceTypeId": "P", "color": "black", "hasMoved": True},
                    {"square": [4, 0], "pieceTypeId": "K", "color": "white"},
                    {"square": [4, 7], "pieceTypeId": "K", "color": "black"},
                ],
            }),
        )
        record.moves.append("a4h4")  # wrapping capture!
        loaded = load_game_record(record)

        # Verify the capture actually worked (pawn is gone).
        assert loaded.state.piece_at((7, 3)).type_id == "R"
        assert loaded.state.piece_at((0, 3)) is None

        curve = evaluate_history(loaded)
        # Ply 0: R=5 vs P=1 → +4.  Ply 1: R only → +5.
        assert curve[0].material == 4
        assert curve[1].material == 5

    def test_wrapping_check_detected(self):
        """Rook delivers check by wrapping — and eval's in_check sees it.

        White king on a4, black rook on h4. On a cylinder the rook wraps
        h→a and attacks the king. evaluate_history must report in_check.

        This is the test that proves eval has full topology context: a
        naive evaluator that ignored topology would look at the flat
        distance from h4 to a4 and miss the wrap-attack.
        """
        record = build_cylinder(
            8, 8,
            slider_range_overrides={},  # uncap — rook needs to reach
            start=PositionDefinition.model_validate({
                "turn": "white",  # white to move, white is in check
                "placements": [
                    {"square": [0, 3], "pieceTypeId": "K", "color": "white"},
                    {"square": [7, 3], "pieceTypeId": "R", "color": "black", "hasMoved": True},
                    {"square": [4, 7], "pieceTypeId": "K", "color": "black"},
                ],
            }),
        )
        loaded = load_game_record(record)
        curve = evaluate_history(loaded)

        # At ply 0 (starting position) white is already in check from
        # the wrapping rook.
        assert curve[0].in_check is True


class TestEvaluateHistoryTorus:
    """Torus 8×8 — no promotion, double-wrapping."""

    def test_pawn_never_promotes_material_stays_pawn(self):
        """On a torus a pawn wrapping past rank 7 stays a pawn — no +8
        promotion swing. This tests that evaluate_history correctly
        respects loaded.topology's periodicity.
        """
        record = build_torus(
            8, 8,
            slider_range_overrides={},
            start=PositionDefinition.model_validate({
                "turn": "white",
                "placements": [
                    {"square": [4, 7], "pieceTypeId": "P", "color": "white", "hasMoved": True},
                    {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
                    {"square": [7, 4], "pieceTypeId": "K", "color": "black"},
                ],
            }),
        )
        # On a torus e8→e1 is a legal single-push (wraps rank 7→0).
        # The UCI token for that is "e8e1" and the promotion suffix is absent.
        record.moves.append("e8e1")
        loaded = load_game_record(record)

        # Pawn wrapped, still a pawn.
        assert loaded.state.piece_at((4, 0)).type_id == "P"

        curve = evaluate_history(loaded)
        # Material unchanged: still +1 (one white pawn).
        assert curve[0].material == 1
        assert curve[1].material == 1

    def test_quiet_game_stays_level(self, torus8):
        """Integration sanity check — real topology, real starting army,
        real move sequence, no captures → flat material curve.

        Torus opening has inset=1 (back ranks 2/7, pawns 3/6) so e3e4
        is the king's-pawn push, not e2e4.
        """
        torus8.moves.extend(["e3e4", "d6d5", "g2f4", "b7c5"])
        loaded = load_game_record(torus8)
        curve = evaluate_history(loaded)

        assert len(curve) == 5  # 4 moves + ply 0
        assert all(e.material == 0 for e in curve)


class TestEvaluateHistoryCustomRuleset:
    """Archbishop + camel + standard pieces — custom material values."""

    def test_custom_piece_values_in_curve(self, archbishop, camel):
        """Capturing an archbishop (value=7) should swing material by 7,
        not by the fallback 6. This verifies evaluate_history reads
        piece_defs correctly through load_game_record.
        """
        custom_pieces = standard_pieces() + [archbishop, camel]
        record = build_flat(
            8, 8,
            pieces=custom_pieces,
            start=PositionDefinition.model_validate({
                "turn": "white",
                "placements": [
                    {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
                    {"square": [1, 0], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                    {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
                    {"square": [1, 7], "pieceTypeId": "A", "color": "black"},  # archbishop
                ],
            }),
        )
        # Rook takes archbishop: Rxb8.
        record.moves.append("b1b8")
        loaded = load_game_record(record)

        # Verify piece_defs carries the custom value through.
        assert loaded.piece_defs["A"].value == 7

        curve = evaluate_history(loaded)
        # Ply 0: R(5) vs A(7) → -2.
        # Ply 1: R(5) vs nothing → +5. Swing of +7 (archbishop value).
        assert curve[0].material == -2
        assert curve[1].material == 5

    def test_camel_capture_uses_its_value(self, camel):
        """Camel has value=3. Capturing one should look like capturing
        a knight material-wise."""
        custom_pieces = standard_pieces() + [camel]
        record = build_flat(
            8, 8,
            pieces=custom_pieces,
            start=PositionDefinition.model_validate({
                "turn": "white",
                "placements": [
                    {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
                    {"square": [4, 0], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                    {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
                    {"square": [4, 7], "pieceTypeId": "C", "color": "black"},  # camel
                ],
            }),
        )
        record.moves.append("e1e8")
        loaded = load_game_record(record)
        curve = evaluate_history(loaded)

        assert curve[0].material == 2   # R(5) vs C(3)
        assert curve[1].material == 5   # R alone
        # Breakdown shows camel disappeared.
        assert curve[0].per_piece["C"] == -1
        assert "C" not in curve[1].per_piece or curve[1].per_piece["C"] == 0

    def test_eval_model_dump_is_json_serializable(self, flat8):
        """The worker returns [e.model_dump() for e in curve] and that
        has to be JSON-serializable for RQ to store it."""
        import json
        flat8.moves.extend(["e2e4", "e7e5"])
        loaded = load_game_record(flat8)
        curve = evaluate_history(loaded)
        payload = [e.model_dump() for e in curve]
        # This must not throw.
        s = json.dumps(payload)
        # Sanity: round-trip keeps the data.
        restored = json.loads(s)
        assert restored[0]["ply"] == 0
        assert restored[1]["uci"] == "e2e4"
        assert "perPiece" in restored[0]  # camelCase in output
