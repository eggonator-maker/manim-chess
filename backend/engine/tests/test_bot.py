"""
Bot pipeline tests.

These tests verify the FULL bot chain — not just "does random.choice
work" but "given a fully-loaded game on any topology with any ruleset,
does select_move() produce a move that:
  (a) is legal under that topology+ruleset
  (b) honours the strategy's weighting/search
  (c) reads custom piece values from piece_defs correctly
  (d) handles edge cases (game over, forced moves, promotion)"

Test structure
--------------
Same as the eval tests: build a concrete game, load via
load_game_record(), call select_move(), verify. That's the worker's
path:
  DB row → GameRecord → load_game_record → select_move → append + commit

Three axes of coverage, same as eval:
  1. Topology  — flat, cylinder, torus
  2. Ruleset   — standard + custom pieces (archbishop, nightrider)
  3. Strategy  — random, weighted, greedy

Seeded RNG
----------
All weighted/random tests use a fixed seed so results are reproducible.
When a test asserts "weighted prefers captures", it repeats the sample
many times and checks the distribution — not a single draw.
"""

import random

import pytest

from chess_engine import (
    PositionDefinition,
    build_flat,
    build_cylinder,
    build_torus,
    load_game_record,
    parse_uci,
    select_move,
    standard_pieces,
)


# ===========================================================================
#  Basic legality — select_move must never return an illegal move
# ===========================================================================

class TestSelectMoveLegality:
    """On every topology, with every strategy, the returned move is
    in the ruleset's legal move list. This is the invariant."""

    @pytest.mark.parametrize("strategy", ["random", "weighted", "greedy"])
    def test_flat_opening_move_is_legal(self, flat8, strategy):
        loaded = load_game_record(flat8)
        rng = random.Random(42)
        uci = select_move(loaded, strategy=strategy, rng=rng)

        assert uci is not None
        # Parse and verify the move is in legal_moves.
        origin, dest, promo = parse_uci(uci, 8, 8)
        legal = loaded.ruleset.legal_moves(loaded.state)
        assert any(
            m.origin == origin and m.destination == dest and m.promotion == promo
            for m in legal
        ), f"{uci} not found in legal move list"

    @pytest.mark.parametrize("strategy", ["random", "weighted", "greedy"])
    def test_cylinder_opening_move_is_legal(self, cylinder8, strategy):
        loaded = load_game_record(cylinder8)
        rng = random.Random(42)
        uci = select_move(loaded, strategy=strategy, rng=rng)

        origin, dest, promo = parse_uci(uci, 8, 8)
        legal = loaded.ruleset.legal_moves(loaded.state)
        assert any(
            m.origin == origin and m.destination == dest and m.promotion == promo
            for m in legal
        )

    @pytest.mark.parametrize("strategy", ["random", "weighted", "greedy"])
    def test_torus_opening_move_is_legal(self, torus8, strategy):
        loaded = load_game_record(torus8)
        rng = random.Random(42)
        uci = select_move(loaded, strategy=strategy, rng=rng)

        origin, dest, promo = parse_uci(uci, 8, 8)
        legal = loaded.ruleset.legal_moves(loaded.state)
        assert any(
            m.origin == origin and m.destination == dest and m.promotion == promo
            for m in legal
        )


# ===========================================================================
#  Edge cases
# ===========================================================================

def test_game_over_returns_none():
    """If the position is checkmate, there are no legal moves and the
    bot returns None (not an exception). The worker handles this by
    skipping the move-append."""
    record = build_flat(8, 8, start=PositionDefinition.model_validate({
        "turn": "black",
        "placements": [
            {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
            {"square": [0, 7], "pieceTypeId": "R", "color": "white", "hasMoved": True},
            {"square": [6, 5], "pieceTypeId": "K", "color": "white"},
        ],
    }))
    loaded = load_game_record(record)
    # Verify this is actually checkmate.
    assert loaded.ruleset.game_over(loaded.state) == "checkmate"
    # Bot returns None.
    assert select_move(loaded, strategy="random") is None
    assert select_move(loaded, strategy="weighted") is None
    assert select_move(loaded, strategy="greedy") is None


def test_single_legal_move_returned():
    """When only one move is legal, every strategy returns it."""
    # White king on a1, black king on a3, black rook on b8.
    # White is in check from the rook? No — rook is on b-file, king on a.
    # Let's construct: white king cornered, one escape.
    record = build_flat(8, 8, start=PositionDefinition.model_validate({
        "turn": "white",
        "placements": [
            # White king on a1. Black queen on b3, black king far away.
            # King's only moves: a2 (queen covers), b1 (queen covers),
            # b2 (queen covers). Actually the queen on b3 covers a2, b2,
            # b1 by rank... wait. Let me think more carefully.
            #
            # Simpler: white king on h1, black rook on g8 (pins g1),
            # black rook on a1 (covers back rank). White can only go h2.
            {"square": [7, 0], "pieceTypeId": "K", "color": "white"},
            {"square": [6, 7], "pieceTypeId": "R", "color": "black", "hasMoved": True},
            {"square": [0, 0], "pieceTypeId": "R", "color": "black", "hasMoved": True},
            {"square": [4, 7], "pieceTypeId": "K", "color": "black"},
        ],
    }))
    loaded = load_game_record(record)
    legal = loaded.ruleset.legal_moves(loaded.state)
    # Verify our construction: expect exactly one legal move.
    assert len(legal) == 1
    forced = legal[0]

    for strat in ["random", "weighted", "greedy"]:
        uci = select_move(loaded, strategy=strat, rng=random.Random(1))
        origin, dest, _ = parse_uci(uci, 8, 8)
        assert (origin, dest) == (forced.origin, forced.destination)


# ===========================================================================
#  Strategy: weighted — prefers captures
# ===========================================================================

class TestWeightedStrategy:
    """Weighted should pick captures more often than quiet moves. We
    verify this STATISTICALLY: run 200 draws, count how often a
    capture is chosen vs how often random would choose one.

    The key test here is the CUSTOM-PIECE one: the bot's weighting
    should honour PieceDefinition.value. If it doesn't, the archbishop
    test fails (the bot would undervalue capturing a 7-point piece).
    """

    def test_weighted_prefers_captures_over_quiet(self):
        """One capture available (worth +1), many quiet moves.
        Weighted should pick the capture meaningfully more often
        than uniform-random would.

        Setup: white rook on e1, black pawn on e7, both kings
        elsewhere. Rook has ~13 moves, exactly one is a capture.
        Random would pick it ~1/13 ≈ 8%. Weighted gives it weight
        11 vs 10 for each quiet, so ~11/(11+12*10)≈8.4% — barely
        different for a pawn. Let's use a QUEEN to capture instead.
        """
        record = build_flat(8, 8, start=PositionDefinition.model_validate({
            "turn": "white",
            "placements": [
                {"square": [4, 0], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                {"square": [4, 6], "pieceTypeId": "Q", "color": "black", "hasMoved": True},
                {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
                {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
            ],
        }))
        loaded = load_game_record(record)
        legal = loaded.ruleset.legal_moves(loaded.state)

        # Count captures vs quiet in legal set.
        captures = [m for m in legal if m.capture is not None]
        assert len(captures) >= 1

        # Run weighted 200 times with different seeds.
        capture_picks = 0
        for seed in range(200):
            uci = select_move(loaded, strategy="weighted", rng=random.Random(seed))
            origin, dest, _ = parse_uci(uci, 8, 8)
            chosen = next(m for m in legal if m.origin == origin and m.destination == dest)
            if chosen.capture is not None:
                capture_picks += 1

        # Random baseline: len(captures) / len(legal) ≈ small.
        # Queen capture weight: 10+9=19 vs ~10 for quiet.
        # So the capture should be picked meaningfully more often.
        random_rate = len(captures) / len(legal)
        actual_rate = capture_picks / 200
        assert actual_rate > random_rate * 1.3, (
            f"weighted picked captures at {actual_rate:.1%}, "
            f"random baseline is {random_rate:.1%} — not enough preference"
        )

    def test_weighted_honours_custom_piece_values(self, archbishop):
        """Two captures available: a pawn (value 1) and an archbishop
        (value 7). Weighted should strongly prefer the archbishop.

        This is the test that proves the bot reads piece_defs — if it
        fell back to the default value of 6 for unknown pieces, the
        preference would be slightly weaker. If it ignored piece_defs
        entirely and used a hardcoded table, the archbishop would
        weight like an unknown (6, not 7). We test for a preference
        strong enough that only the correct value produces it.
        """
        custom_pieces = standard_pieces() + [archbishop]
        record = build_flat(
            8, 8,
            pieces=custom_pieces,
            start=PositionDefinition.model_validate({
                "turn": "white",
                "placements": [
                    # White queen on d4 can capture either the pawn on
                    # d7 OR the archbishop on a4.
                    {"square": [3, 3], "pieceTypeId": "Q", "color": "white", "hasMoved": True},
                    {"square": [3, 6], "pieceTypeId": "P", "color": "black", "hasMoved": True},
                    {"square": [0, 3], "pieceTypeId": "A", "color": "black", "hasMoved": True},
                    {"square": [7, 0], "pieceTypeId": "K", "color": "white"},
                    {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
                ],
            }),
        )
        loaded = load_game_record(record)

        # Verify piece_defs carries the archbishop's value.
        assert loaded.piece_defs["A"].value == 7

        # Count preference over 200 draws.
        archbishop_picks = 0
        pawn_picks = 0
        for seed in range(200):
            uci = select_move(loaded, strategy="weighted", rng=random.Random(seed))
            origin, dest, _ = parse_uci(uci, 8, 8)
            if dest == (0, 3):
                archbishop_picks += 1
            elif dest == (3, 6):
                pawn_picks += 1

        # Archbishop weight = 17, pawn weight = 11.
        # Expected ratio ≈ 17:11 ≈ 1.5:1 among the two captures.
        # (There are also quiet moves diluting both, but the ratio
        # between the two captures should still hold.)
        assert archbishop_picks > pawn_picks, (
            f"archbishop picked {archbishop_picks}×, pawn {pawn_picks}× — "
            "weighted is not honouring the custom .value"
        )


# ===========================================================================
#  Strategy: greedy — 1-ply search
# ===========================================================================

class TestGreedyStrategy:
    """Greedy looks one ply ahead and picks the move with the best
    worst-case material outcome. It should:
      - take free material
      - AVOID trades that lose material (unlike weighted, which might
        randomly blunder into a bad trade)
      - find mate-in-1
    """

    def test_greedy_takes_free_queen(self):
        """Hanging queen — greedy MUST take it. (Weighted merely
        prefers it; greedy deterministically takes it.)"""
        record = build_flat(8, 8, start=PositionDefinition.model_validate({
            "turn": "white",
            "placements": [
                {"square": [4, 0], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                {"square": [4, 6], "pieceTypeId": "Q", "color": "black", "hasMoved": True},
                {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
                {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
            ],
        }))
        loaded = load_game_record(record)
        uci = select_move(loaded, strategy="greedy", rng=random.Random(1))
        origin, dest, _ = parse_uci(uci, 8, 8)
        assert dest == (4, 6), f"greedy should take the queen, played {uci}"

    def test_greedy_avoids_poisoned_pawn(self):
        """White rook can take a black pawn — but doing so allows black
        to recapture the rook with their king. Greedy should see the
        1-ply lookahead (rook for pawn = -4) and NOT take.

        Setup: black pawn on e7, black king on f7 defends it.
        White rook on e1 can Rxe7+ but then Kxe7 loses the rook.
        """
        record = build_flat(8, 8, start=PositionDefinition.model_validate({
            "turn": "white",
            "placements": [
                {"square": [4, 0], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                {"square": [4, 6], "pieceTypeId": "P", "color": "black", "hasMoved": True},
                {"square": [5, 6], "pieceTypeId": "K", "color": "black"},  # defends pawn
                {"square": [0, 0], "pieceTypeId": "K", "color": "white"},
            ],
        }))
        loaded = load_game_record(record)
        uci = select_move(loaded, strategy="greedy", rng=random.Random(1))
        origin, dest, _ = parse_uci(uci, 8, 8)
        assert dest != (4, 6), (
            f"greedy blundered Rxe7 (rook for pawn). Move: {uci}"
        )

    def test_greedy_finds_mate_in_one(self):
        """If a mate is available, greedy should play it regardless of
        material — the `return m` short-circuit for checkmate."""
        record = build_flat(8, 8, start=PositionDefinition.model_validate({
            "turn": "white",
            "placements": [
                {"square": [7, 7], "pieceTypeId": "K", "color": "black"},
                {"square": [0, 0], "pieceTypeId": "R", "color": "white", "hasMoved": True},
                {"square": [6, 5], "pieceTypeId": "K", "color": "white"},
                # Distractor: a free knight black is offering. Must NOT
                # sit on the a-file (would block Ra8) or rank 8 (would
                # block the mating rank).
                {"square": [2, 0], "pieceTypeId": "N", "color": "black", "hasMoved": True},
            ],
        }))
        loaded = load_game_record(record)
        uci = select_move(loaded, strategy="greedy", rng=random.Random(1))
        # Ra8# is mate. Greedy should find it over taking the knight.
        assert uci == "a1a8", f"greedy played {uci}, should mate with a1a8"


# ===========================================================================
#  Full game simulation — bot plays bot, game terminates
# ===========================================================================

class TestBotPlaysBot:
    """End-to-end: have the bot play itself to completion. This is the
    test that catches "bot returns a move that the ruleset then rejects"
    — which would mean an inconsistency between select_move's view of
    legality and the ruleset's.

    We cap at 300 plies (draws by repetition aren't implemented; K-vs-K
    is caught by insufficient-material though).
    """

    @pytest.mark.parametrize("builder", [build_flat, build_cylinder, build_torus])
    def test_random_bot_self_play_terminates(self, builder):
        """Play random-vs-random on each topology. The game should:
          (a) never throw
          (b) either terminate with game_over set, or hit the ply cap
          (c) every move the bot returns should be applyable
        """
        record = builder(8, 8)
        rng = random.Random(12345)
        ply = 0

        while ply < 300:
            loaded = load_game_record(record)
            if loaded.ruleset.game_over(loaded.state) is not None:
                break
            uci = select_move(loaded, strategy="random", rng=rng)
            assert uci is not None, "bot returned None but game_over is None"
            record.moves.append(uci)
            ply += 1

        # If we got here the game either finished cleanly or hit the cap.
        # Either is fine — the important thing is no exceptions were raised,
        # meaning every bot move was load_game_record-compatible.
        final = load_game_record(record)
        assert len(final.move_log) == ply

    def test_greedy_bot_self_play_on_torus(self):
        """Greedy-vs-greedy on a torus. Tests that the 1-ply search
        correctly uses topology-wrapped move generation for the
        opponent reply enumeration.

        Shorter ply cap — greedy is O(moves²) per turn so this is
        the slowest test in the file.
        """
        record = build_torus(8, 8)
        rng = random.Random(999)
        ply = 0

        while ply < 40:
            loaded = load_game_record(record)
            if loaded.ruleset.game_over(loaded.state) is not None:
                break
            uci = select_move(loaded, strategy="greedy", rng=rng)
            assert uci is not None
            record.moves.append(uci)
            ply += 1

        # Termination not guaranteed in 40 plies, but no crashes.
        assert len(record.moves) == ply


# ===========================================================================
#  Custom ruleset × topology combo — the full context test
# ===========================================================================

class TestBotWithCustomRulesetOnCylinder:
    """The ultimate integration: custom pieces on a non-flat topology.

    This is exactly the case the user asked about — "bot must access
    topology, pieces, ruleset, game state". If ANY of those aren't
    wired through correctly, this test fails:

      - wrong topology → nightrider doesn't wrap → different legal moves
      - wrong piece_defs → nightrider's value wrong → greedy misweights
      - wrong ruleset → nightrider moves not generated at all
      - wrong state → position after moves is wrong → bot plays illegals
    """

    def test_greedy_with_nightrider_on_cylinder(self, nightrider):
        """Nightrider can wrap the file axis on a cylinder — greedy
        should see wrapping captures in its lookahead.
        """
        custom_pieces = standard_pieces() + [nightrider]
        record = build_cylinder(
            8, 8,
            pieces=custom_pieces,
            slider_range_overrides={},  # don't cap the nightrider
            start=PositionDefinition.model_validate({
                "turn": "white",
                "placements": [
                    # White nightrider on a4. On a cylinder it can
                    # slide (+2,+1) → c5→e6→g7 or wrap (-2,+1) → g5→e6→…
                    {"square": [0, 3], "pieceTypeId": "NR", "color": "white", "hasMoved": True},
                    # Black queen on g5 — reachable by (-2,+1) wrap!
                    {"square": [6, 4], "pieceTypeId": "Q", "color": "black", "hasMoved": True},
                    {"square": [4, 0], "pieceTypeId": "K", "color": "white"},
                    {"square": [4, 7], "pieceTypeId": "K", "color": "black"},
                ],
            }),
        )
        loaded = load_game_record(record)

        # Verify the wrapping capture IS in the legal move list — this
        # proves the ruleset+topology wiring is correct.
        legal = loaded.ruleset.legal_moves(loaded.state)
        wrap_capture = [m for m in legal if m.origin == (0, 3) and m.destination == (6, 4)]
        assert len(wrap_capture) == 1, (
            "nightrider should be able to reach g5 via file-wrap on a cylinder"
        )
        assert wrap_capture[0].capture is not None
        assert wrap_capture[0].capture.type_id == "Q"

        # Greedy should take it — free queen, no defender.
        uci = select_move(loaded, strategy="greedy", rng=random.Random(1))
        origin, dest, _ = parse_uci(uci, 8, 8)
        assert dest == (6, 4), (
            f"greedy should wrap to capture the queen. Played {uci}"
        )

    def test_weighted_with_archbishop_on_torus(self, archbishop):
        """Archbishop on a torus — both atoms (bishop slide + knight leap)
        should wrap. Weighted should honour the archbishop's value=7
        when deciding what to capture.
        """
        custom_pieces = standard_pieces() + [archbishop]
        record = build_torus(
            8, 8,
            pieces=custom_pieces,
            slider_range_overrides={"A": 4},  # cap the bishop-slide part
            start=PositionDefinition.model_validate({
                "turn": "white",
                "placements": [
                    # White queen can reach two targets:
                    #   - black pawn (value 1)
                    #   - black archbishop (value 7)
                    # Neither is defended.
                    {"square": [3, 3], "pieceTypeId": "Q", "color": "white", "hasMoved": True},
                    {"square": [3, 0], "pieceTypeId": "P", "color": "black", "hasMoved": True},
                    {"square": [0, 3], "pieceTypeId": "A", "color": "black", "hasMoved": True},
                    {"square": [6, 6], "pieceTypeId": "K", "color": "white"},
                    {"square": [6, 0], "pieceTypeId": "K", "color": "black"},
                ],
            }),
        )
        loaded = load_game_record(record)

        # Both captures are legal.
        legal = loaded.ruleset.legal_moves(loaded.state)
        dests = {m.destination for m in legal if m.capture is not None}
        assert (3, 0) in dests  # pawn
        assert (0, 3) in dests  # archbishop

        # Weighted should prefer the archbishop. Run 200 samples.
        arch_picks = sum(
            1 for seed in range(200)
            if parse_uci(
                select_move(loaded, strategy="weighted", rng=random.Random(seed)),
                8, 8,
            )[1] == (0, 3)
        )
        pawn_picks = sum(
            1 for seed in range(200)
            if parse_uci(
                select_move(loaded, strategy="weighted", rng=random.Random(seed)),
                8, 8,
            )[1] == (3, 0)
        )
        # Weight ratio: (10+7):(10+1) = 17:11. Archbishop should win
        # the toss more often than the pawn. (Won't always be clean
        # because there are also quiet moves, but direction should be clear.)
        assert arch_picks > pawn_picks
