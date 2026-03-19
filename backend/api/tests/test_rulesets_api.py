"""
Ruleset endpoint tests.

The interesting cases are validation (royal-piece requirement, dupe
IDs) and the create→game flow (a saved ruleset can be used to start
a game, and the game is self-contained afterwards).
"""

from __future__ import annotations

from typing import Any


# A minimal-but-valid custom piece set. One royal, one fairy leaper.
# Piece IDs don't cover the standard six, so creating a ruleset with
# just these pieces requires a starting layout.
WAZIR_SET = [
    {
        "id": "K",
        "name": "King",
        "glyphs": {"white": "♔", "black": "♚"},
        "orientation": "none",
        "isRoyal": True,
        "movement": [{
            "kind": "leap",
            "vectors": [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]],
            "can": ["move", "capture"],
        }],
    },
    {
        "id": "W",
        "name": "Wazir",
        "glyphs": {"white": "W", "black": "w"},
        "orientation": "none",
        "isRoyal": False,
        "value": 2,
        "movement": [{
            "kind": "leap",
            "vectors": [[1, 0], [-1, 0], [0, 1], [0, -1]],
            "can": ["move", "capture"],
        }],
    },
]

# A 4×4 starting layout for WAZIR_SET. Kings on the back ranks,
# wazirs in front. Simple enough to hand-verify; playable enough that
# game-creation tests can make a move.
WAZIR_START = {
    "turn": "white",
    "placements": [
        {"square": [0, 0], "pieceTypeId": "W", "color": "white"},
        {"square": [1, 0], "pieceTypeId": "K", "color": "white"},
        {"square": [2, 0], "pieceTypeId": "W", "color": "white"},
        {"square": [3, 0], "pieceTypeId": "W", "color": "white"},
        {"square": [0, 3], "pieceTypeId": "W", "color": "black"},
        {"square": [1, 3], "pieceTypeId": "K", "color": "black"},
        {"square": [2, 3], "pieceTypeId": "W", "color": "black"},
        {"square": [3, 3], "pieceTypeId": "W", "color": "black"},
    ],
}


def wazir_body(**overrides: Any) -> dict[str, Any]:
    """The canonical wazir-set create body. Tests that want to poke at
    one field (bad start, missing dimension, etc.) override just that."""
    body = {
        "name": "Wazir chess",
        "pieces": WAZIR_SET,
        "start": WAZIR_START,
        "start_n": 4,
        "start_m": 4,
    }
    body.update(overrides)
    return body


def test_get_standard_pieces(client):
    """The reference endpoint — no auth."""
    r = client.get("/api/rulesets/standard")
    assert r.status_code == 200
    pieces = r.json()["pieces"]
    assert len(pieces) == 6
    ids = {p["id"] for p in pieces}
    assert ids == {"K", "Q", "R", "B", "N", "P"}


def test_create_and_get_ruleset(alice):
    r = alice.post("/api/rulesets", json=wazir_body())
    assert r.status_code == 200, r.text
    body = r.json()
    rsid = body["id"]
    assert body["name"] == "Wazir chess"
    assert len(body["pieces"]) == 2

    # Get it back
    r = alice.get(f"/api/rulesets/{rsid}")
    assert r.status_code == 200
    assert r.json()["pieces"][1]["id"] == "W"


def test_list_rulesets(alice):
    alice.post("/api/rulesets", json=wazir_body(name="A"))
    alice.post("/api/rulesets", json=wazir_body(name="B"))
    r = alice.get("/api/rulesets")
    assert r.status_code == 200
    names = {rs["name"] for rs in r.json()}
    assert names == {"A", "B"}
    # Summary carries the size-lock so the lobby can disable n/m inputs
    # without a detail round-trip.
    for rs in r.json():
        assert rs["start_n"] == 4
        assert rs["start_m"] == 4


def test_create_game_with_ruleset(alice):
    """The whole point: save a ruleset, start a game with it."""
    rsid = alice.post("/api/rulesets", json=wazir_body()).json()["id"]

    r = alice.post("/api/games", json={"topology": "flat", "ruleset_id": rsid})
    assert r.status_code == 200
    # Game's record inlines the wazir set, NOT standard pieces.
    pieces = r.json()["state"]["record"]["pieces"]
    ids = {p["id"] for p in pieces}
    assert ids == {"K", "W"}


def test_game_survives_ruleset_deletion(alice):
    """Games are self-contained — deleting the template doesn't break them."""
    rsid = alice.post("/api/rulesets", json=wazir_body()).json()["id"]
    gid = alice.post("/api/games", json={"ruleset_id": rsid}).json()["id"]

    alice.delete(f"/api/rulesets/{rsid}")

    # Game still loads fine.
    state = alice.get(f"/api/games/{gid}").json()
    assert state["ply"] == 0
    assert {p["id"] for p in state["record"]["pieces"]} == {"K", "W"}


def test_rejects_no_royal(alice):
    no_royal = [{
        "id": "X",
        "name": "Thing",
        "glyphs": {"white": "X", "black": "x"},
        "orientation": "none",
        "isRoyal": False,
        "movement": [{"kind": "leap", "vectors": [[1, 0]], "can": ["move"]}],
    }]
    r = alice.post("/api/rulesets", json={"name": "bad", "pieces": no_royal})
    assert r.status_code == 422


def test_rejects_duplicate_ids(alice):
    dupes = WAZIR_SET + [WAZIR_SET[1]]  # two wazirs with id "W"
    r = alice.post("/api/rulesets", json=wazir_body(pieces=dupes))
    assert r.status_code == 422


def test_rejects_empty(alice):
    r = alice.post("/api/rulesets", json={"name": "bad", "pieces": []})
    assert r.status_code == 422


def test_update_ruleset(alice):
    rsid = alice.post("/api/rulesets", json=wazir_body(name="v1")).json()["id"]
    # Swap to just the king — layout must be rewritten to drop the W
    # placements, otherwise _validate_start rejects the orphan refs.
    king_only_start = {
        "turn": "white",
        "placements": [
            {"square": [1, 0], "pieceTypeId": "K", "color": "white"},
            {"square": [1, 3], "pieceTypeId": "K", "color": "black"},
        ],
    }
    r = alice.put(f"/api/rulesets/{rsid}", json={
        "name": "v2",
        "pieces": [WAZIR_SET[0]],
        "start": king_only_start,
        "start_n": 4,
        "start_m": 4,
    })
    assert r.status_code == 200
    assert r.json()["name"] == "v2"
    assert len(r.json()["pieces"]) == 1


def test_delete_ruleset(alice):
    rsid = alice.post("/api/rulesets", json=wazir_body()).json()["id"]
    alice.delete(f"/api/rulesets/{rsid}")
    assert alice.get(f"/api/rulesets/{rsid}").status_code == 404


def test_ownership_enforced(client):
    """Bob can't read/edit/delete alice's ruleset."""
    client.headers["X-User-Id"] = "alice"
    rsid = client.post("/api/rulesets", json=wazir_body()).json()["id"]

    client.headers["X-User-Id"] = "bob"
    assert client.get(f"/api/rulesets/{rsid}").status_code == 403
    assert client.put(f"/api/rulesets/{rsid}", json=wazir_body()).status_code == 403
    assert client.delete(f"/api/rulesets/{rsid}").status_code == 403


# ---------------------------------------------------------------------------
#  Starting-layout validation
# ---------------------------------------------------------------------------

def test_start_layout_roundtrip(alice):
    """Layout, n, m all come back from GET."""
    rsid = alice.post("/api/rulesets", json=wazir_body()).json()["id"]
    rs = alice.get(f"/api/rulesets/{rsid}").json()
    assert rs["start_n"] == 4
    assert rs["start_m"] == 4
    assert rs["start"]["turn"] == "white"
    assert len(rs["start"]["placements"]) == 8


def test_rejects_missing_layout_with_nonstandard_ids(alice):
    """No layout + piece IDs don't cover the standard six → can't form a game."""
    r = alice.post("/api/rulesets", json={"name": "bad", "pieces": WAZIR_SET})
    assert r.status_code == 422
    assert "starting layout" in r.json()["detail"]


def test_accepts_no_layout_when_standard_ids_covered(alice):
    """Standard six pieces → no layout needed; standard_start_position works."""
    std = alice.get("/api/rulesets/standard").json()["pieces"]
    r = alice.post("/api/rulesets", json={"name": "tweaked", "pieces": std})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["start"] is None
    assert body["start_n"] is None


def test_rejects_layout_referencing_unknown_piece(alice):
    bad_start = dict(WAZIR_START)
    bad_start["placements"] = WAZIR_START["placements"] + [
        {"square": [2, 1], "pieceTypeId": "X", "color": "white"},
    ]
    r = alice.post("/api/rulesets", json=wazir_body(start=bad_start))
    assert r.status_code == 422
    assert "X" in r.json()["detail"]


def test_rejects_layout_with_offboard_square(alice):
    bad_start = dict(WAZIR_START)
    bad_start["placements"] = WAZIR_START["placements"] + [
        {"square": [4, 0], "pieceTypeId": "W", "color": "white"},
    ]
    r = alice.post("/api/rulesets", json=wazir_body(start=bad_start))
    assert r.status_code == 422
    assert "outside" in r.json()["detail"]


def test_rejects_layout_without_dimensions(alice):
    r = alice.post("/api/rulesets", json=wazir_body(start_n=None, start_m=None))
    assert r.status_code == 422
    assert "start_n" in r.json()["detail"]


def test_update_adds_layout_to_previously_unlayouted(alice):
    """Start without a layout (standard IDs) then add one via PUT."""
    std = alice.get("/api/rulesets/standard").json()["pieces"]
    rsid = alice.post("/api/rulesets", json={"name": "std", "pieces": std}).json()["id"]
    # Now give it a custom 5×5 layout with just a few pieces.
    small_start = {
        "turn": "white",
        "placements": [
            {"square": [2, 0], "pieceTypeId": "K", "color": "white"},
            {"square": [2, 4], "pieceTypeId": "K", "color": "black"},
        ],
    }
    r = alice.put(f"/api/rulesets/{rsid}", json={
        "name": "std",
        "pieces": std,
        "start": small_start,
        "start_n": 5,
        "start_m": 5,
    })
    assert r.status_code == 200
    assert r.json()["start_n"] == 5
    assert len(r.json()["start"]["placements"]) == 2
