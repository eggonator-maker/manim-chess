"""
Worker task tests.

We call the task functions DIRECTLY rather than going through RQ's
enqueue, because the task functions are the interesting logic — RQ
itself is well-tested elsewhere. The one exception is
`test_jobs_router_evaluate_roundtrip` which exercises the full
enqueue → poll-status path with fakeredis in sync mode.

Pattern throughout: create a game via the HTTP API (exercises the same
code path as real use), then poke at it with the task functions (which
open their own session on the same sqlite file the fixture set up).
"""

from __future__ import annotations

import pytest

from chess_api.worker.tasks import bot_move_task, evaluate_game_task


# ===========================================================================
#  Bot move
# ===========================================================================

class TestBotMoveTask:

    def _create_bot_game(self, alice, creator_plays: str = "white") -> str:
        r = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": creator_plays,
            "play_vs_bot": True,
            "bot_strategy": "random",
        })
        assert r.status_code == 200, r.text
        return r.json()["id"]

    def test_happy_path_advances_ply(self, alice):
        """Human is white (ply 0 → their move). Make a human move, then
        call bot_move_task at ply 1 — should commit a move and land on
        ply 2."""
        gid = self._create_bot_game(alice, creator_plays="white")

        # Human plays e2-e4
        r = alice.post(f"/api/games/{gid}/move", json={
            "origin": [4, 1], "destination": [4, 3], "promotion": None,
        })
        assert r.json()["ok"] is True
        assert r.json()["state"]["ply"] == 1

        # Bot replies
        result = bot_move_task(gid, expected_ply=1, seed=42)
        assert result["status"] == "done"
        assert result["ply"] == 2
        # UCI is 4-char origin+dest (possibly +1 promo char; not at ply 2)
        assert isinstance(result["uci"], str) and len(result["uci"]) >= 4

        # Fetch state through the API and verify ply really advanced.
        state = alice.get(f"/api/games/{gid}").json()
        assert state["ply"] == 2
        # Bot's move should be the second entry in the record's move list
        # and match what the task returned.
        assert state["record"]["moves"][-1] == result["uci"]

    def test_move_is_legal(self, alice):
        """The bot's chosen move should pass the engine's validator."""
        from chess_engine import GameRecord, load_game_record, parse_uci

        gid = self._create_bot_game(alice, creator_plays="black")

        # Creator plays black → bot is white, moves first.
        result = bot_move_task(gid, expected_ply=0, seed=7)
        assert result["status"] == "done"

        # Reconstruct the PRE-move position and check the chosen UCI
        # appears in the legal-move set from its origin square.
        state_json = alice.get(f"/api/games/{gid}").json()
        record = GameRecord.model_validate(state_json["record"])
        # Strip the bot's move so we're validating against the position
        # it was chosen from.
        record.moves = record.moves[:-1]
        loaded = load_game_record(record)

        origin, dest, promo = parse_uci(result["uci"], loaded.topology.nf, loaded.topology.nr)
        legal = loaded.ruleset.moves_from(loaded.state, origin)
        assert any(m.destination == dest and m.promotion == promo for m in legal)

    def test_stale_ply_is_skipped(self, alice):
        """If the game advanced between enqueue and execution, bail."""
        gid = self._create_bot_game(alice, creator_plays="white")

        # Job was "enqueued at ply 0" (simulated).  Before it runs,
        # the human moves — now ply is 1.
        alice.post(f"/api/games/{gid}/move", json={
            "origin": [4, 1], "destination": [4, 3], "promotion": None,
        })

        result = bot_move_task(gid, expected_ply=0)
        assert result["status"] == "skipped"
        assert result["reason"] == "stale"
        assert result["actual_ply"] == 1

        # Game state unchanged by the skipped job.
        assert alice.get(f"/api/games/{gid}").json()["ply"] == 1

    def test_missing_game(self, alice):
        # `alice` fixture is needed only so the DB is initialised.
        result = bot_move_task("not-a-real-uuid", expected_ply=0)
        assert result["status"] == "skipped"
        assert "not found" in result["reason"]

    def test_respects_strategy(self, alice):
        """Greedy with a fixed seed should produce the same move twice;
        weighted with the same seed should also be deterministic. We
        can't easily assert "greedy is better than random" in a single
        ply, so we just check determinism-under-seed."""
        gid = self._create_bot_game(alice, creator_plays="black")

        # Patch the game's strategy by going through the model directly.
        # (The create endpoint set it to "random"; override to greedy.)
        from chess_api.db import SessionLocal
        from chess_api.models import Game
        with SessionLocal() as db:
            g = db.get(Game, gid)
            g.bot_strategy = "greedy"
            db.commit()

        r1 = bot_move_task(gid, expected_ply=0, seed=123)
        # Reset the game (delete bot's move) so we can re-run at ply 0.
        with SessionLocal() as db:
            g = db.get(Game, gid)
            import json as _json
            rec = _json.loads(g.record_json)
            rec["moves"] = []
            g.record_json = _json.dumps(rec)
            g.ply = 0
            g.result = None
            db.commit()

        r2 = bot_move_task(gid, expected_ply=0, seed=123)
        assert r1["uci"] == r2["uci"]


# ===========================================================================
#  History evaluation
# ===========================================================================

class TestEvaluateGameTask:

    def _create_game_and_play(self, alice, n_moves: int) -> str:
        """Flat 8x8, creator plays both seats (no bot), play n opening
        moves so we have a history to evaluate."""
        r = alice.post("/api/games", json={"topology": "flat", "n": 8})
        gid = r.json()["id"]

        # Scripted opening — don't capture anything, so material stays 0.
        # White:  e2-e4, g1-f3, ...
        # Black:  e7-e5, b8-c6, ...
        line = [
            ([4, 1], [4, 3]),  # e2e4
            ([4, 6], [4, 4]),  # e7e5
            ([6, 0], [5, 2]),  # g1f3
            ([1, 7], [2, 5]),  # b8c6
        ]
        for (origin, dest) in line[:n_moves]:
            r = alice.post(f"/api/games/{gid}/move", json={
                "origin": origin, "destination": dest, "promotion": None,
            })
            assert r.json()["ok"] is True, r.json()
        return gid

    def test_entry_count_matches_ply_plus_one(self, alice):
        gid = self._create_game_and_play(alice, n_moves=3)

        result = evaluate_game_task(gid)
        assert result["status"] == "done"
        assert result["ply"] == 3
        # N+1 entries: ply 0 (start) through ply N.
        assert len(result["entries"]) == 4
        # Ply 0 has no leading move; every subsequent ply does.
        assert result["entries"][0]["uci"] is None
        for e in result["entries"][1:]:
            assert isinstance(e["uci"], str)
            assert e["ply"] >= 1

    def test_quiet_moves_preserve_material_balance(self, alice):
        gid = self._create_game_and_play(alice, n_moves=4)

        result = evaluate_game_task(gid)
        # No captures in the scripted line → material stays at 0 throughout.
        for e in result["entries"]:
            assert e["material"] == 0

    def test_cache_hit(self, alice):
        """Second call at the same ply should hit the cache and not
        recompute. We verify via the status string and by confirming
        the entries are identical."""
        gid = self._create_game_and_play(alice, n_moves=2)

        r1 = evaluate_game_task(gid)
        assert r1["status"] == "done"

        r2 = evaluate_game_task(gid)
        assert r2["status"] == "cached"
        assert r2["entries"] == r1["entries"]

    def test_cache_invalidates_on_new_move(self, alice):
        gid = self._create_game_and_play(alice, n_moves=2)

        r1 = evaluate_game_task(gid)
        assert r1["status"] == "done"
        assert r1["ply"] == 2

        # Play one more move → cache should miss.
        alice.post(f"/api/games/{gid}/move", json={
            "origin": [6, 0], "destination": [5, 2], "promotion": None,
        })

        r2 = evaluate_game_task(gid)
        assert r2["status"] == "done"   # NOT cached
        assert r2["ply"] == 3
        assert len(r2["entries"]) == 4

    def test_missing_game(self, alice):
        result = evaluate_game_task("nope")
        assert result["status"] == "error"


# ===========================================================================
#  Auto-enqueue integration (fakeredis sync mode)
# ===========================================================================

class TestAutoEnqueue:
    """These tests exercise the _maybe_enqueue_bot hook in games.py.

    With fakeredis in sync mode, enqueue() runs the task inline. So
    posting a human move to a bot game should — in a single HTTP call —
    commit the human move AND commit the bot reply, landing on ply 2.
    """

    def test_move_auto_enqueues_bot_reply(self, alice, fakeredis_sync):
        r = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "white", "play_vs_bot": True,
            "bot_strategy": "random",
        })
        gid = r.json()["id"]

        # Human plays. In sync mode the bot reply happens inside the
        # enqueue call inside make_move, so by the time we fetch state
        # afterwards, ply should be 2.
        r = alice.post(f"/api/games/{gid}/move", json={
            "origin": [4, 1], "destination": [4, 3], "promotion": None,
        })
        assert r.json()["ok"] is True
        # botJobId should be set (the enqueue succeeded)
        assert r.json()["botJobId"] is not None

        # Fetch fresh state — ply should be 2 (human + bot).
        state = alice.get(f"/api/games/{gid}").json()
        assert state["ply"] == 2
        # And it's white's turn again.
        assert state["turn"] == "white"

    def test_create_with_bot_as_white_auto_enqueues_first_move(
        self, alice, fakeredis_sync,
    ):
        """Creator plays black, bot plays white → bot moves first.
        create_game should enqueue that opening move."""
        r = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "black", "play_vs_bot": True,
            "bot_strategy": "random",
        })
        gid = r.json()["id"]

        # In sync mode the bot's opening move ran inline during create.
        state = alice.get(f"/api/games/{gid}").json()
        assert state["ply"] == 1
        # And it's now black's (the human's) turn.
        assert state["turn"] == "black"

    def test_no_enqueue_when_opponent_is_human(self, alice, fakeredis_sync):
        """Non-bot game: move endpoint shouldn't enqueue anything."""
        r = alice.post("/api/games", json={"topology": "flat", "n": 8})
        gid = r.json()["id"]

        r = alice.post(f"/api/games/{gid}/move", json={
            "origin": [4, 1], "destination": [4, 3], "promotion": None,
        })
        assert r.json()["ok"] is True
        assert r.json()["botJobId"] is None

        # Ply is 1 — no bot reply.
        assert alice.get(f"/api/games/{gid}").json()["ply"] == 1


# ===========================================================================
#  Jobs router — enqueue + poll status
# ===========================================================================

class TestJobsRouter:

    def test_evaluate_roundtrip(self, alice, fakeredis_sync):
        r = alice.post("/api/games", json={"topology": "flat", "n": 8})
        gid = r.json()["id"]

        # Kick off an eval.
        r = alice.post(f"/api/games/{gid}/evaluate")
        assert r.status_code == 200
        job_id = r.json()["jobId"]

        # Poll it.  Sync mode → already finished.
        r = alice.get(f"/api/jobs/{job_id}")
        assert r.status_code == 200
        body = r.json()
        assert body["status"] == "finished"
        assert body["result"]["game_id"] == gid
        assert len(body["result"]["entries"]) == 1  # just ply 0

    def test_bot_move_nudge(self, alice, fakeredis_sync):
        """Manual bot-move endpoint — useful when a job failed and the
        game is stuck."""
        r = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "black", "play_vs_bot": True,
        })
        gid = r.json()["id"]
        # Sync create already ran the bot's first move → ply 1.
        # Play the human reply, which auto-enqueues another bot move → ply 3.
        # To test the NUDGE, we need a state where it's the bot's turn but
        # no job is queued.  Easiest: direct DB surgery to set ply back.
        #
        # Simpler: test the nudge on a fresh non-bot game by temporarily
        # making the seat a bot.  Actually simplest — just verify the
        # endpoint returns a job id and the job result looks right, since
        # auto-enqueue already covered the "move gets made" assertion.

        r = alice.post(f"/api/games/{gid}/bot-move")
        assert r.status_code == 200
        job_id = r.json()["jobId"]

        r = alice.get(f"/api/jobs/{job_id}")
        # The nudge will have run; it's a stale-or-done situation
        # depending on what the auto-enqueue left behind.  Either way
        # the job exists and finished.
        assert r.json()["status"] == "finished"

    def test_evaluate_on_missing_game_404s(self, alice, fakeredis_sync):
        r = alice.post("/api/games/nope/evaluate")
        assert r.status_code == 404

    def test_job_status_unknown_id(self, alice, fakeredis_sync):
        r = alice.get("/api/jobs/not-a-job")
        assert r.status_code == 200
        assert r.json()["status"] == "unknown"
