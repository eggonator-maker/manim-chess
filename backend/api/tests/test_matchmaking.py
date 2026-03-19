"""
Matchmaking endpoint + WebSocket tests.

Two-user flows use the bare `client` fixture and swap X-User-Id
manually — the `alice`/`bob` fixtures can't coexist in one test
because they both mutate the same underlying TestClient's headers.

WS tests open a `client.websocket_connect("/ws/lobby?userId=...")`
context, then hit HTTP endpoints on the same TestClient and assert
on what arrives down the socket. TestClient runs the ASGI app on a
portal thread, so HTTP-during-open-WS interleaving Just Works.
"""

from __future__ import annotations

import pytest


# ---------------------------------------------------------------------------
#  Helpers
# ---------------------------------------------------------------------------

def _as(client, user: str):
    """Switch the test client's auth header and return it — lets one
    TestClient play both alice and bob in the same test. Purely a
    readability aid: `_as(client, "alice").post(...)` reads better
    than an inline headers mutation."""
    client.headers["X-User-Id"] = user
    return client


# ===========================================================================
#  CRUD — create / list / cancel
# ===========================================================================

class TestMatchRequestCRUD:

    def test_create_returns_payload(self, alice):
        r = alice.post("/api/matchmaking", json={
            "topology": "torus", "n": 10, "creator_plays": "black",
        })
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["creator_name"] == "alice"
        assert body["creator_plays"] == "black"
        assert body["topology"] == "torus"
        assert body["n"] == 10
        assert body["m"] is None
        assert body["ruleset_name"] is None
        # Creator's own POST response reflects `yours=True`.
        assert body["yours"] is True

    def test_create_defaults(self, alice):
        r = alice.post("/api/matchmaking", json={})
        assert r.status_code == 200
        body = r.json()
        assert body["topology"] == "flat"
        assert body["n"] == 8
        assert body["creator_plays"] == "white"

    def test_create_with_invalid_ruleset_404s(self, alice):
        r = alice.post("/api/matchmaking", json={"ruleset_id": "nope"})
        assert r.status_code == 404

    def test_create_snapshots_ruleset_name(self, alice):
        # Stand up a ruleset first. Reuse the piece fixture from
        # test_rulesets_api — avoids duplicating a valid piece shape.
        from tests.test_rulesets_api import wazir_body
        rs = alice.post("/api/rulesets", json=wazir_body()).json()
        r = alice.post("/api/matchmaking", json={"ruleset_id": rs["id"]})
        assert r.status_code == 200
        body = r.json()
        assert body["ruleset_id"] == rs["id"]
        assert body["ruleset_name"] == "Wazir chess"
        # Layouted ruleset → request inherits the locked dimensions.
        assert body["n"] == 4
        assert body["m"] == 4

    def test_list_empty(self, alice):
        r = alice.get("/api/matchmaking")
        assert r.status_code == 200
        assert r.json() == []

    def test_yours_flag_is_per_viewer(self, client):
        """alice's request shows `yours=True` to alice, `yours=False` to bob."""
        req = _as(client, "alice").post("/api/matchmaking", json={}).json()

        alice_view = _as(client, "alice").get("/api/matchmaking").json()
        bob_view   = _as(client, "bob").get("/api/matchmaking").json()

        assert alice_view[0]["id"] == req["id"]
        assert alice_view[0]["yours"] is True
        assert bob_view[0]["id"] == req["id"]
        assert bob_view[0]["yours"] is False

    def test_cancel_own_request(self, alice):
        req = alice.post("/api/matchmaking", json={}).json()
        r = alice.delete(f"/api/matchmaking/{req['id']}")
        assert r.status_code == 200
        assert r.json() == {"ok": True}
        assert alice.get("/api/matchmaking").json() == []

    def test_cancel_foreign_request_forbidden(self, client):
        req = _as(client, "alice").post("/api/matchmaking", json={}).json()
        r = _as(client, "bob").delete(f"/api/matchmaking/{req['id']}")
        assert r.status_code == 403
        # Still there.
        assert len(_as(client, "alice").get("/api/matchmaking").json()) == 1

    def test_cancel_nonexistent_404(self, alice):
        r = alice.delete("/api/matchmaking/made-up-id")
        assert r.status_code == 404


# ===========================================================================
#  Accept — the main flow
# ===========================================================================

class TestAccept:

    def test_accept_creates_game_with_both_seated(self, client):
        """alice posts → bob accepts → Game exists with alice=white, bob=black."""
        req = _as(client, "alice").post(
            "/api/matchmaking", json={"creator_plays": "white"},
        ).json()

        r = _as(client, "bob").post(f"/api/matchmaking/{req['id']}/accept", json={})
        assert r.status_code == 200, r.text
        body = r.json()
        gid = body["game_id"]
        assert body["your_seat"] == "black"  # alice took white → bob gets black

        # Both users can fetch the game and see their seat.
        bob_state = _as(client, "bob").get(f"/api/games/{gid}").json()
        assert bob_state["seats"]["yourSeat"] == "black"
        assert bob_state["seats"]["white"] is not None
        assert bob_state["seats"]["black"] is not None

        alice_state = _as(client, "alice").get(f"/api/games/{gid}").json()
        assert alice_state["seats"]["yourSeat"] == "white"

    def test_accept_seat_assignment_creator_black(self, client):
        """If creator wanted black, joiner gets white."""
        req = _as(client, "alice").post(
            "/api/matchmaking", json={"creator_plays": "black"},
        ).json()
        r = _as(client, "bob").post(f"/api/matchmaking/{req['id']}/accept", json={})
        assert r.json()["your_seat"] == "white"

        gid = r.json()["game_id"]
        assert _as(client, "alice").get(f"/api/games/{gid}").json()["seats"]["yourSeat"] == "black"

    def test_accept_deletes_request(self, client):
        req = _as(client, "alice").post("/api/matchmaking", json={}).json()
        _as(client, "bob").post(f"/api/matchmaking/{req['id']}/accept", json={})
        # Request is gone from the lobby.
        assert _as(client, "alice").get("/api/matchmaking").json() == []

    def test_accept_own_request_rejected(self, alice):
        req = alice.post("/api/matchmaking", json={}).json()
        r = alice.post(f"/api/matchmaking/{req['id']}/accept", json={})
        assert r.status_code == 400
        # Request survives the failed self-accept.
        assert len(alice.get("/api/matchmaking").json()) == 1

    def test_accept_nonexistent_404(self, alice):
        r = alice.post("/api/matchmaking/nope/accept", json={})
        assert r.status_code == 404

    def test_accept_twice_second_404s(self, client):
        """Race simulation — bob accepts, then carol tries the same id."""
        req = _as(client, "alice").post("/api/matchmaking", json={}).json()
        r1 = _as(client, "bob").post(f"/api/matchmaking/{req['id']}/accept", json={})
        assert r1.status_code == 200
        r2 = _as(client, "carol").post(f"/api/matchmaking/{req['id']}/accept", json={})
        assert r2.status_code == 404

    def test_accepted_game_respects_config(self, client):
        """The posted config (topology/n/m) flows through to the game record."""
        req = _as(client, "alice").post("/api/matchmaking", json={
            "topology": "cylinder", "n": 6, "m": 12,
        }).json()
        gid = _as(client, "bob").post(
            f"/api/matchmaking/{req['id']}/accept", json={},
        ).json()["game_id"]
        rec = _as(client, "bob").get(f"/api/games/{gid}").json()["record"]
        assert rec["board"]["topology"] == "cylinder"
        assert rec["board"]["n"] == 6
        assert rec["board"]["m"] == 12

    def test_accepted_game_is_playable(self, client):
        """End-to-end sanity: after accept, white can make the first move."""
        req = _as(client, "alice").post(
            "/api/matchmaking", json={"creator_plays": "white"},
        ).json()
        gid = _as(client, "bob").post(
            f"/api/matchmaking/{req['id']}/accept", json={},
        ).json()["game_id"]

        # alice is white → she moves first. e2e4 on standard 8×8.
        r = _as(client, "alice").post(f"/api/games/{gid}/move", json={
            "origin": [4, 1], "destination": [4, 3], "promotion": None,
        })
        assert r.status_code == 200, r.text
        assert r.json()["ok"] is True

    def test_accept_with_layouted_ruleset(self, client):
        """Layouted ruleset flows through accept → game has the custom start."""
        from tests.test_rulesets_api import wazir_body
        rs = _as(client, "alice").post("/api/rulesets", json=wazir_body()).json()
        req = _as(client, "alice").post(
            "/api/matchmaking", json={"ruleset_id": rs["id"]},
        ).json()

        gid = _as(client, "bob").post(
            f"/api/matchmaking/{req['id']}/accept", json={},
        ).json()["game_id"]

        rec = _as(client, "bob").get(f"/api/games/{gid}").json()["record"]
        assert rec["board"]["n"] == 4
        assert rec["board"]["m"] == 4
        placements = rec["start"]["placements"]
        assert len(placements) == 8
        assert {p["pieceTypeId"] for p in placements} == {"K", "W"}

    def test_create_match_rejects_mismatched_n_with_layout(self, client):
        """Validation fires at request-create time so bob never sees a
        config that'll fail when he joins."""
        from tests.test_rulesets_api import wazir_body
        rs = _as(client, "alice").post("/api/rulesets", json=wazir_body()).json()
        r = _as(client, "alice").post("/api/matchmaking", json={
            "ruleset_id": rs["id"], "n": 10,
        })
        assert r.status_code == 400
        assert "locked" in r.json()["detail"]


# ===========================================================================
#  WebSocket — event delivery
# ===========================================================================

class TestLobbyWebSocket:
    """These tests rely on the TestClient's portal threading: opening a
    WS connection and then hitting HTTP routes on the same client
    interleaves correctly. `ws.receive_json()` blocks until the server
    pushes a frame, which the HTTP route's `await lobby.broadcast()`
    does synchronously before returning."""

    def test_create_broadcasts_to_all(self, client):
        """bob's open socket hears alice's match.created."""
        with client.websocket_connect("/ws/lobby?userId=bob") as ws:
            req = _as(client, "alice").post("/api/matchmaking", json={
                "topology": "torus", "n": 10,
            }).json()

            ev = ws.receive_json()
            assert ev["type"] == "match.created"
            assert ev["request"]["id"] == req["id"]
            assert ev["request"]["creator_name"] == "alice"
            # Broadcast payload's `yours` is the CREATOR's perspective —
            # the frontend recomputes. bob should see alice's True here;
            # that's expected and documented.
            assert ev["request"]["topology"] == "torus"

    def test_cancel_broadcasts_removed(self, client):
        with client.websocket_connect("/ws/lobby?userId=bob") as ws:
            req = _as(client, "alice").post("/api/matchmaking", json={}).json()
            created = ws.receive_json()
            assert created["type"] == "match.created"

            _as(client, "alice").delete(f"/api/matchmaking/{req['id']}")
            removed = ws.receive_json()
            assert removed["type"] == "match.removed"
            assert removed["request_id"] == req["id"]

    def test_accept_sends_targeted_then_broadcast(self, client):
        """On accept: creator and joiner get `match.accepted`; everyone
        gets `match.removed`. A single participant's socket sees both,
        in that order (targeted events are sent first)."""
        with client.websocket_connect("/ws/lobby?userId=alice") as alice_ws:
            req = _as(client, "alice").post("/api/matchmaking", json={}).json()
            # Drain alice's own match.created broadcast.
            assert alice_ws.receive_json()["type"] == "match.created"

            _as(client, "bob").post(f"/api/matchmaking/{req['id']}/accept", json={})

            accepted = alice_ws.receive_json()
            assert accepted["type"] == "match.accepted"
            assert accepted["game_id"]
            assert accepted["request_id"] == req["id"]

            removed = alice_ws.receive_json()
            assert removed["type"] == "match.removed"
            assert removed["request_id"] == req["id"]

    def test_accept_does_not_target_third_party(self, client):
        """carol (not involved) should only hear `match.removed`, not
        `match.accepted` — that event is targeted to participants."""
        with client.websocket_connect("/ws/lobby?userId=carol") as carol_ws:
            req = _as(client, "alice").post("/api/matchmaking", json={}).json()
            assert carol_ws.receive_json()["type"] == "match.created"

            _as(client, "bob").post(f"/api/matchmaking/{req['id']}/accept", json={})

            # carol gets ONLY the broadcast removal, not the targeted accept.
            ev = carol_ws.receive_json()
            assert ev["type"] == "match.removed"

    def test_multiple_tabs_same_user_both_receive(self, client):
        """Same user with two lobby tabs open — both sockets are in the
        manager's set, both should hear broadcasts."""
        with client.websocket_connect("/ws/lobby?userId=alice") as ws1, \
             client.websocket_connect("/ws/lobby?userId=alice") as ws2:
            _as(client, "bob").post("/api/matchmaking", json={})
            assert ws1.receive_json()["type"] == "match.created"
            assert ws2.receive_json()["type"] == "match.created"

    def test_ws_auth_reject_in_token_mode(self, tmp_path, monkeypatch):
        """No token query param in token mode → WS closes with 1008.
        Can't use the `client` fixture directly because it pins
        AUTH_MODE=dev; roll a fresh app with token mode."""
        db_file = tmp_path / "test.db"
        monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file}")
        monkeypatch.setenv("AUTH_MODE", "token")
        monkeypatch.setenv("SECRET_KEY", "test-secret")

        from chess_api.config import get_settings
        from chess_api import db
        get_settings.cache_clear()
        db._reset_for_tests()

        from fastapi.testclient import TestClient
        from chess_api.main import app
        from starlette.websockets import WebSocketDisconnect

        with TestClient(app) as c:
            # No ?token= → auth fails → server closes with 1008. The
            # TestClient surfaces this as a WebSocketDisconnect carrying
            # the close code.
            with pytest.raises(WebSocketDisconnect) as exc:
                with c.websocket_connect("/ws/lobby"):
                    pass  # never reached — close happens before accept
            assert exc.value.code == 1008

        get_settings.cache_clear()
        db._reset_for_tests()


# ===========================================================================
#  WS manager unit-level — broadcast cleanup of dead sockets
# ===========================================================================

class TestConnectionManager:
    """Direct tests of the in-memory manager's bookkeeping. The
    broadcast-drops-dead-socket path is hard to trigger through the
    TestClient (sockets close cleanly there), so exercise it by
    handing the manager a stub that raises on send."""

    @pytest.mark.anyio
    async def test_broadcast_drops_dead_socket(self):
        from chess_api.ws import LobbyConnectionManager

        class _Dead:
            async def send_json(self, _): raise RuntimeError("socket dead")

        mgr = LobbyConnectionManager()
        # Skip connect() (it would try to accept a real WS) — insert
        # the stub directly. This mirrors what a crashed-client socket
        # would look like: still registered, but sends fail.
        mgr._conns["alice"].add(_Dead())  # type: ignore[arg-type]
        assert "alice" in mgr._conns

        await mgr.broadcast({"type": "test"})
        # Failed send should have evicted the socket AND cleaned up
        # the now-empty user entry.
        assert "alice" not in mgr._conns

    @pytest.mark.anyio
    async def test_send_to_drops_dead_socket(self):
        from chess_api.ws import LobbyConnectionManager

        class _Dead:
            async def send_json(self, _): raise RuntimeError("socket dead")

        mgr = LobbyConnectionManager()
        mgr._conns["alice"].add(_Dead())  # type: ignore[arg-type]
        await mgr.send_to("alice", {"type": "test"})
        assert "alice" not in mgr._conns

    @pytest.mark.anyio
    async def test_send_to_nonexistent_user_noop(self):
        from chess_api.ws import LobbyConnectionManager
        mgr = LobbyConnectionManager()
        # Shouldn't raise, shouldn't create an empty entry.
        await mgr.send_to("ghost", {"type": "test"})
        assert "ghost" not in mgr._conns
