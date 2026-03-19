"""
Queue wiring & job-lifecycle tests.

`test_worker.py` exercises the TASK FUNCTIONS — this file exercises the
glue around them:

  • queue.py's lazy-singleton behaviour (get_redis/get_queue cache and
    reuse, _reset_for_tests actually resets)
  • sync-mode executes inline, async-mode defers
  • redis-down during auto-enqueue doesn't break the move endpoint
  • failed jobs surface as status="failed" with exc info
  • bot task on a finished game skips cleanly
  • eval with captures produces nonzero material entries
  • status normalisation in the jobs router (the .get(status, "queued")
    fallback — RQ has more statuses than the four we expose)
"""

from __future__ import annotations

import json

import fakeredis
import pytest
from rq import Queue
from rq.job import Job


# ===========================================================================
#  queue.py — lazy singletons & reset hook
# ===========================================================================

class TestQueueModule:
    """Direct unit tests of the queue module's singleton machinery.

    These don't need the full `client` fixture — they test the module
    in isolation with nothing but a fakeredis instance. The one thing
    they DO need is a fresh module state per test, so each test clears
    with `_reset_for_tests(None)` at entry AND exit.
    """

    def setup_method(self):
        from chess_api import queue
        queue._reset_for_tests(None)

    def teardown_method(self):
        from chess_api import queue
        queue._reset_for_tests(None)

    def test_get_queue_is_lazy_singleton(self):
        """Second call returns the same Queue object."""
        from chess_api import queue as q

        fake = fakeredis.FakeRedis()
        q._reset_for_tests(fake, sync=True)

        q1 = q.get_queue()
        q2 = q.get_queue()
        assert q1 is q2

    def test_get_redis_is_lazy_singleton(self):
        from chess_api import queue as q

        fake = fakeredis.FakeRedis()
        q._reset_for_tests(fake, sync=True)

        r1 = q.get_redis()
        r2 = q.get_redis()
        assert r1 is r2
        assert r1 is fake  # the reset hook installed OUR connection

    def test_reset_clears_singletons(self):
        from chess_api import queue as q

        q._reset_for_tests(fakeredis.FakeRedis(), sync=True)
        q1 = q.get_queue()

        q._reset_for_tests(fakeredis.FakeRedis(), sync=True)
        q2 = q.get_queue()
        assert q1 is not q2  # fresh queue after reset

    def test_reset_none_clears_everything(self):
        from chess_api import queue as q

        q._reset_for_tests(fakeredis.FakeRedis(), sync=True)
        assert q._queue is not None
        assert q._redis_conn is not None

        q._reset_for_tests(None)
        assert q._queue is None
        assert q._redis_conn is None

    def test_sync_mode_runs_task_inline(self):
        """With sync=True, enqueue() executes immediately and the
        result is available without running a worker."""
        from chess_api import queue as q

        q._reset_for_tests(fakeredis.FakeRedis(), sync=True)

        job = q.get_queue().enqueue(_add, 3, 4)
        # In sync mode the job ran during enqueue; result is there now.
        assert job.return_value() == 7

    def test_async_mode_defers_execution(self):
        """With sync=False, enqueue() stores the job but doesn't run
        it — result is None until a worker picks it up."""
        from chess_api import queue as q

        q._reset_for_tests(fakeredis.FakeRedis(), sync=False)
        queue = q.get_queue()
        # Confirm we actually built an async queue — the whole point
        # of the sync kwarg.
        assert queue.is_async is True

        job = queue.enqueue(_add, 3, 4)
        # Not run → no result.
        assert job.return_value() is None
        # …but the job is sitting on the queue waiting for a worker.
        assert job.id in queue.job_ids

    def test_sync_mode_queue_is_not_async(self):
        from chess_api import queue as q

        q._reset_for_tests(fakeredis.FakeRedis(), sync=True)
        assert q.get_queue().is_async is False


# Top-level function for RQ enqueue — RQ needs to pickle the function
# reference, so it can't be a local def or a lambda.
def _add(a: int, b: int) -> int:
    return a + b


def _boom() -> None:
    raise RuntimeError("intentional test failure")


# ===========================================================================
#  Redis-down fallback — auto-enqueue is best-effort
# ===========================================================================

class TestRedisDownFallback:
    """The move endpoint's _maybe_enqueue_bot wraps the enqueue in a
    try/except. Redis being down should NOT cause the HTTP move to fail
    — the human's move commits, they just don't get an automatic bot
    reply."""

    def test_move_succeeds_when_enqueue_raises(self, alice, monkeypatch):
        # Create a bot game. No fakeredis fixture here — we're about to
        # make enqueue blow up anyway.
        r = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "white", "play_vs_bot": True,
        })
        gid = r.json()["id"]

        # Monkeypatch get_queue() to raise — simulates redis connection
        # refused, DNS failure on the service name, whatever.
        from chess_api import queue as q

        def _raise():
            raise ConnectionRefusedError("redis is down")
        monkeypatch.setattr(q, "get_queue", _raise)

        # The move should STILL succeed.
        r = alice.post(f"/api/games/{gid}/move", json={
            "origin": [4, 1], "destination": [4, 3], "promotion": None,
        })
        assert r.status_code == 200
        assert r.json()["ok"] is True
        # …but botJobId is None because the enqueue failed.
        assert r.json()["botJobId"] is None

        # Game state reflects the human move only.
        state = alice.get(f"/api/games/{gid}").json()
        assert state["ply"] == 1

    def test_create_succeeds_when_enqueue_raises(self, alice, monkeypatch):
        """Same for create_game — bot-as-white enqueues the opening
        move. Enqueue failure should not block game creation."""
        from chess_api import queue as q

        def _raise():
            raise ConnectionRefusedError("redis is down")
        monkeypatch.setattr(q, "get_queue", _raise)

        r = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "black", "play_vs_bot": True,
        })
        assert r.status_code == 200
        # Game exists, bot just hasn't moved yet.
        gid = r.json()["id"]
        state = alice.get(f"/api/games/{gid}").json()
        assert state["ply"] == 0


# ===========================================================================
#  Failed jobs
# ===========================================================================

class TestFailedJobs:
    """When a task raises, the job lands in the failed registry.
    GET /jobs/{id} should report status=failed — not queued, not
    finished, not a 500."""

    def test_failed_job_reports_status_failed(self, alice, fakeredis_sync):
        """Enqueue a function that raises; poll its status."""
        from chess_api.queue import get_queue, get_redis

        # _boom raises RuntimeError. Sync mode means the failure happens
        # during enqueue; RQ catches it and sets the job's status to
        # failed rather than propagating.
        job = get_queue().enqueue(_boom)

        # Verify at the RQ level first — if this fails, the router test
        # below is meaningless.
        fetched = Job.fetch(job.id, connection=get_redis())
        assert fetched.is_failed

        # Now through the router.
        r = alice.get(f"/api/jobs/{job.id}")
        assert r.status_code == 200
        body = r.json()
        assert body["status"] == "failed"
        assert body["result"] is None

    def test_evaluate_task_on_corrupt_record_fails(self, alice, fakeredis_sync):
        """A real-ish failure path: a game with a malformed record_json
        that parses as JSON but fails engine hydration (bad UCI token
        in the move list).

        We build this by writing garbage directly to the DB — the HTTP
        layer would never let this through, but simulating a corrupt
        row is the honest way to test that the jobs router doesn't
        pretend failed jobs succeeded.
        """
        # Create a legit game first so we have a row to corrupt.
        gid = alice.post("/api/games", json={"topology": "flat", "n": 8}).json()["id"]

        from chess_api.db import SessionLocal
        from chess_api.models import Game

        with SessionLocal() as db:
            g = db.get(Game, gid)
            rec = json.loads(g.record_json)
            rec["moves"] = ["not-a-valid-uci-token-!!!"]
            g.record_json = json.dumps(rec)
            g.ply = 1
            db.commit()

        # Enqueue via the router — same path as the frontend.
        r = alice.post(f"/api/games/{gid}/evaluate")
        job_id = r.json()["jobId"]

        r = alice.get(f"/api/jobs/{job_id}")
        assert r.json()["status"] == "failed"


# ===========================================================================
#  Jobs router — status normalisation
# ===========================================================================

class TestStatusNormalisation:
    """The router maps RQ's richer status set to four values. "deferred",
    "scheduled", etc. → "queued". We can't easily produce those statuses
    with sync-mode fakeredis, but we CAN test the mapping dict directly
    by constructing a job and poking its status field."""

    def test_unknown_rq_status_falls_back_to_queued(self, alice):
        """RQ has statuses beyond the four we expose (queued/started/
        finished/failed): "deferred" (waiting on a dependency),
        "scheduled", "canceled", etc. The router maps anything unknown
        to "queued".

        To test this without fighting RQ's result-storage internals,
        we set up a private async-mode queue on a dedicated fakeredis.
        Async mode means enqueue() DOESN'T run the job, so there's no
        result to scrub — we just nudge the status to "deferred" and
        fetch through the router.

        The router only needs `get_redis()` to return the right
        connection for Job.fetch — it doesn't care about get_queue().
        So we plumb the fakeredis in with _reset_for_tests, but with
        sync=False this time (unlike the rest of the file).
        """
        from chess_api import queue as q

        fake = fakeredis.FakeRedis()
        q._reset_for_tests(fake, sync=False)
        try:
            # Enqueued but NOT executed — status is "queued", result None.
            job = q.get_queue().enqueue(_add, 1, 1)
            assert job.return_value() is None  # sanity: truly un-run

            # Flip to a status the router doesn't recognise.
            job.set_status("deferred")

            r = alice.get(f"/api/jobs/{job.id}")
            assert r.json()["status"] == "queued"
            assert r.json()["result"] is None
        finally:
            q._reset_for_tests(None)

    def test_known_queued_status_passes_through(self, alice):
        """Sanity pair to the above — a genuinely queued job (never
        run) maps to queued unchanged."""
        from chess_api import queue as q

        fake = fakeredis.FakeRedis()
        q._reset_for_tests(fake, sync=False)
        try:
            job = q.get_queue().enqueue(_add, 5, 6)
            # Default status for an async-mode un-run job is "queued".
            assert job.get_status() == "queued"

            r = alice.get(f"/api/jobs/{job.id}")
            assert r.json()["status"] == "queued"
        finally:
            q._reset_for_tests(None)

    def test_nonexistent_job_returns_unknown(self, alice, fakeredis_sync):
        """Already covered in test_worker but repeated here because
        this file's charter is "queue & status wiring" — the reader
        shouldn't have to hunt elsewhere for this case."""
        r = alice.get("/api/jobs/00000000-does-not-exist")
        assert r.status_code == 200
        assert r.json()["status"] == "unknown"
        assert r.json()["result"] is None


# ===========================================================================
#  Bot-task edge cases missed in test_worker
# ===========================================================================

class TestBotTaskEdgeCases:

    def test_bot_skips_when_game_over(self, alice):
        """Game with a result already set — bot_move_task should skip
        without mutating anything."""
        from chess_api.db import SessionLocal
        from chess_api.models import Game
        from chess_api.worker.tasks import bot_move_task

        gid = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "white", "play_vs_bot": True,
        }).json()["id"]

        # Stamp a result directly — simulating "the game ended but
        # an old bot job was still queued".
        with SessionLocal() as db:
            g = db.get(Game, gid)
            g.result = "stalemate"
            db.commit()

        result = bot_move_task(gid, expected_ply=0)
        assert result["status"] == "skipped"
        assert "over" in result["reason"]

        # Ply unchanged.
        with SessionLocal() as db:
            assert db.get(Game, gid).ply == 0

    def test_bot_defaults_to_weighted_when_strategy_unset(self, alice):
        """If Game.bot_strategy is NULL, the task falls back to
        'weighted'. We can't assert the strategy was 'weighted' from
        the output (all strategies produce legal moves) but we CAN
        verify a NULL strategy doesn't crash."""
        from chess_api.db import SessionLocal
        from chess_api.models import Game
        from chess_api.worker.tasks import bot_move_task

        gid = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "black", "play_vs_bot": True,
        }).json()["id"]

        # Wipe the strategy.
        with SessionLocal() as db:
            g = db.get(Game, gid)
            g.bot_strategy = None
            db.commit()

        result = bot_move_task(gid, expected_ply=0, seed=1)
        assert result["status"] == "done"
        # Move was made, game advanced.
        assert result["ply"] == 1

    def test_sequential_bot_moves_respect_staleness(self, alice, fakeredis_sync):
        """Double-nudge: enqueue two bot-move jobs for the same ply.
        First one runs, advances ply. Second one is stale, skips.
        In sync mode they run sequentially inside this test."""
        gid = alice.post("/api/games", json={
            "topology": "flat", "n": 8,
            "creator_plays": "black", "play_vs_bot": True,
        }).json()["id"]

        # Sync-mode create already enqueued the bot's opening move →
        # ply is now 1 (verified in test_worker.py). For THIS test,
        # we want to start at a known state where it's the bot's turn
        # and NO job is pending — so the human plays, auto-enqueue
        # fires, and we then double-nudge.
        alice.post(f"/api/games/{gid}/move", json={
            "origin": [4, 6], "destination": [4, 4], "promotion": None,
        })
        # Auto-enqueue already ran the bot reply → ply is 3 now.
        # We'll double-nudge at ply 3 via the manual endpoint.

        ply_before = alice.get(f"/api/games/{gid}").json()["ply"]

        # Human plays again so it's the bot's turn.  After this, ply
        # should be ply_before+2 (human + auto-bot), and THEN we nudge
        # twice in a row.
        #
        # Actually this is getting convoluted. The simpler test: call
        # bot_move_task directly twice with the same expected_ply.
        from chess_api.worker.tasks import bot_move_task

        # Reset to a clean state: bot's turn, known ply.
        from chess_api.db import SessionLocal
        from chess_api.models import Game
        with SessionLocal() as db:
            g = db.get(Game, gid)
            rec = json.loads(g.record_json)
            rec["moves"] = []  # back to ply 0, white (bot)'s turn
            g.record_json = json.dumps(rec)
            g.ply = 0
            g.result = None
            db.commit()

        r1 = bot_move_task(gid, expected_ply=0, seed=5)
        r2 = bot_move_task(gid, expected_ply=0, seed=5)
        assert r1["status"] == "done"
        assert r2["status"] == "skipped"
        assert r2["reason"] == "stale"
        assert r2["actual_ply"] == 1


# ===========================================================================
#  Eval with nonzero material
# ===========================================================================

class TestEvalWithCaptures:
    """test_worker's eval tests use quiet moves only. This verifies the
    curve actually reflects captures."""

    def test_material_goes_positive_after_white_capture(self, alice):
        """Play a line where white captures a pawn on ply 3 — material
        should be 0,0,0,+1 at plies 0-3."""
        from chess_api.worker.tasks import evaluate_game_task

        gid = alice.post("/api/games", json={"topology": "flat", "n": 8}).json()["id"]

        # 1. e2-e4  e7-e5  2. d2-d4 exd4  (black takes — material goes
        # negative from white's POV).  Actually easier to reason:
        #   1. e2-e4  d7-d5  2. exd5
        # At ply 3, white has captured a black pawn → material = +1.
        line = [
            ([4, 1], [4, 3]),  # e2e4
            ([3, 6], [3, 4]),  # d7d5
            ([4, 3], [3, 4]),  # e4xd5 — capture!
        ]
        for (o, d) in line:
            r = alice.post(f"/api/games/{gid}/move", json={
                "origin": o, "destination": d, "promotion": None,
            })
            assert r.json()["ok"], f"move {o}→{d} rejected: {r.json()}"

        result = evaluate_game_task(gid)
        assert result["status"] == "done"
        mats = [e["material"] for e in result["entries"]]
        assert mats == [0, 0, 0, 1], f"expected [0,0,0,1], got {mats}"

        # The ply-3 entry should also show the pawn imbalance in the
        # per-piece breakdown.
        assert result["entries"][3]["perPiece"]["P"] == 1

    def test_eval_at_ply_zero(self, alice):
        """Brand-new game, no moves. Should produce one entry at ply 0
        with material 0."""
        from chess_api.worker.tasks import evaluate_game_task

        gid = alice.post("/api/games", json={"topology": "flat", "n": 8}).json()["id"]

        result = evaluate_game_task(gid)
        assert result["ply"] == 0
        assert len(result["entries"]) == 1
        assert result["entries"][0]["material"] == 0
        assert result["entries"][0]["uci"] is None
        assert result["entries"][0]["gameOver"] is None


# ===========================================================================
#  Multi-job flow — several jobs on the queue at once
# ===========================================================================

class TestMultiJobFlow:

    def test_multiple_games_multiple_evals(self, alice, fakeredis_sync):
        """Two games, one eval job each — they don't interfere, and
        each job's result is the correct game's data."""
        g1 = alice.post("/api/games", json={"topology": "flat", "n": 8}).json()["id"]
        g2 = alice.post("/api/games", json={"topology": "cylinder", "n": 8}).json()["id"]

        # Play one move in g1 so their ply counts differ.
        alice.post(f"/api/games/{g1}/move", json={
            "origin": [4, 1], "destination": [4, 3], "promotion": None,
        })

        j1 = alice.post(f"/api/games/{g1}/evaluate").json()["jobId"]
        j2 = alice.post(f"/api/games/{g2}/evaluate").json()["jobId"]

        r1 = alice.get(f"/api/jobs/{j1}").json()["result"]
        r2 = alice.get(f"/api/jobs/{j2}").json()["result"]

        assert r1["game_id"] == g1
        assert r2["game_id"] == g2
        assert r1["ply"] == 1
        assert r2["ply"] == 0

    def test_job_id_is_unique_per_enqueue(self, alice, fakeredis_sync):
        """Two evals of the same game → distinct job ids, both finished,
        both returning the same (cached) payload."""
        gid = alice.post("/api/games", json={"topology": "flat", "n": 8}).json()["id"]

        j1 = alice.post(f"/api/games/{gid}/evaluate").json()["jobId"]
        j2 = alice.post(f"/api/games/{gid}/evaluate").json()["jobId"]
        assert j1 != j2

        r1 = alice.get(f"/api/jobs/{j1}").json()
        r2 = alice.get(f"/api/jobs/{j2}").json()
        assert r1["status"] == "finished"
        assert r2["status"] == "finished"
        assert r1["result"]["entries"] == r2["result"]["entries"]
        # Second one hit the on-row cache.
        assert r2["result"]["status"] == "cached"
