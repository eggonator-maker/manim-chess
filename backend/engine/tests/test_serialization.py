"""GameRecord round-trip: load → play → dump → reload → same state."""

import json

from chess_engine import (
    GameRecord,
    apply_move,
    build_flat,
    load_game_record,
)


def test_load_empty_record():
    record = build_flat(8, 8)
    loaded = load_game_record(record)
    assert loaded.topology.nf == 8
    assert loaded.topology.nr == 8
    assert loaded.state.turn.value == 0  # white
    assert len(loaded.state.pieces) == 32
    assert loaded.move_log == []


def test_load_with_moves_replays():
    record = build_flat(8, 8)
    record.moves.extend(["e2e4", "e7e5", "g1f3"])
    loaded = load_game_record(record)
    assert len(loaded.move_log) == 3
    assert loaded.state.turn.value == 1  # black to move after 3 plies
    # e2 is empty, e4 occupied.
    assert loaded.state.piece_at((4, 1)) is None
    assert loaded.state.piece_at((4, 3)) is not None
    assert loaded.state.piece_at((4, 3)).type_id == "P"
    # f3 has a knight.
    assert loaded.state.piece_at((5, 2)).type_id == "N"


def test_json_roundtrip():
    """Record → JSON → record → load → same position."""
    record = build_flat(8, 8)
    record.moves.extend(["e2e4", "e7e5"])

    # Dump to JSON using camelCase aliases.
    as_json = record.model_dump_json(by_alias=True, exclude_none=True)
    parsed = json.loads(as_json)

    # Verify camelCase on the wire.
    assert "isRoyal" in parsed["pieces"][0]
    assert "pieceTypeId" in parsed["start"]["placements"][0]

    # Reload and verify state matches.
    record2 = GameRecord.model_validate_json(as_json)
    loaded1 = load_game_record(record)
    loaded2 = load_game_record(record2)

    # Same pieces on the same squares.
    assert set(loaded1.state.pieces.keys()) == set(loaded2.state.pieces.keys())
    for sq in loaded1.state.pieces:
        p1 = loaded1.state.pieces[sq]
        p2 = loaded2.state.pieces[sq]
        assert p1.type_id == p2.type_id
        assert p1.color == p2.color


def test_loaded_game_has_all_context(flat8, archbishop):
    """The LoadedGame bundle carries everything — verify each field."""
    # Add a custom piece so piece_defs has something non-standard.
    record = build_flat(8, 8, pieces=list(flat8.pieces) + [archbishop])
    loaded = load_game_record(record)

    # topology
    assert loaded.topology.id == "flat"
    assert loaded.topology.nf == 8

    # ruleset — can generate moves.
    assert len(loaded.ruleset.legal_moves(loaded.state)) == 20

    # piece_defs — includes the custom archbishop with its value.
    assert "A" in loaded.piece_defs
    assert loaded.piece_defs["A"].value == 7

    # state — correct starting position.
    assert loaded.state.piece_at((4, 0)).type_id == "K"

    # move_log — empty at game start.
    assert loaded.move_log == []

    # record — the original, preserved for re-export.
    assert loaded.record.board.topology == "flat"
