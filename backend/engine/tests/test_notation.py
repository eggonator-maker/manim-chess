"""UCI round-trip."""

import pytest

from chess_engine import move_to_uci, parse_uci, square_name, parse_square


def test_square_name_basic():
    assert square_name((0, 0)) == "a1"
    assert square_name((7, 7)) == "h8"
    assert square_name((4, 1)) == "e2"


def test_parse_square_roundtrip():
    for f in range(8):
        for r in range(8):
            name = square_name((f, r))
            assert parse_square(name, 8, 8) == (f, r)


def test_parse_square_out_of_range():
    with pytest.raises(ValueError):
        parse_square("i1", 8, 8)  # file 8 on an 8-file board
    with pytest.raises(ValueError):
        parse_square("a9", 8, 8)  # rank 8 on an 8-rank board


def test_parse_square_rectangular():
    # a12 is legal iff nr >= 12
    assert parse_square("a12", 8, 12) == (0, 11)
    with pytest.raises(ValueError):
        parse_square("a12", 8, 8)


def test_uci_quiet_move():
    assert move_to_uci((4, 1), (4, 3)) == "e2e4"
    assert parse_uci("e2e4", 8, 8) == ((4, 1), (4, 3), None)


def test_uci_promotion():
    assert move_to_uci((4, 6), (4, 7), "Q") == "e7e8q"
    assert parse_uci("e7e8q", 8, 8) == ((4, 6), (4, 7), "Q")


def test_uci_large_board():
    # Ranks >9 need multi-digit parsing
    uci = move_to_uci((0, 10), (0, 11))
    assert uci == "a11a12"
    assert parse_uci(uci, 8, 12) == ((0, 10), (0, 11), None)
