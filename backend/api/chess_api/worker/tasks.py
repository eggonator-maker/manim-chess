"""
RQ task functions.

These run in a SEPARATE process from the API. The contract with RQ is
simple: functions take primitive args (game_id, ply), return
JSON-serialisable dicts. RQ stores the return value under the job id;
GET /jobs/{id} reads it back.

The worker process sees the same DATABASE_URL as the API (docker-compose
points both at a shared sqlite file on a volume), so SessionLocal()
here hits the same rows that the routers write.

Two tasks:
  • bot_move_task(game_id, expected_ply)
      Pick one move for whoever's turn it is, commit it, return the UCI.
      Guarded on `expected_ply` — if the game advanced between enqueue
      and execution (e.g. a human moved, or a duplicate job ran first),
      the task bails as a no-op.
  • evaluate_game_task(game_id)
      Material-over-time curve. Cached on the Game row at
      (eval_cache_json, eval_cache_ply) so repeated requests at the same
      ply are free.
"""

from __future__ import annotations

import json
import random
from typing import Any

from chess_engine import (
    evaluate_history,
    load_game_record,
    move_to_uci,
    parse_uci,
    select_move,
)

from .. import game_service as gs
from ..db import SessionLocal
from ..models import Game


# ===========================================================================
#  Bot move
# ===========================================================================

def bot_move_task(
    game_id: str,
    expected_ply: int,
    *,
    seed: int | None = None,
) -> dict[str, Any]:
    """Play one move for the side to move.

    `expected_ply` is the game's ply count at the time the job was
    enqueued. If on execution the ply has changed, we skip — either a
    human beat us to it (open seat + bot seat → race), or this is a
    duplicate enqueue. Either way, playing now would be wrong.

    `seed` is test-only. Production callers leave it None.
    """
    db = SessionLocal()
    try:
        game = db.get(Game, game_id)
        if game is None:
            return {"status": "skipped", "reason": "game not found"}
        if game.result is not None:
            return {"status": "skipped", "reason": f"game over: {game.result}"}
        if game.ply != expected_ply:
            # Staleness guard. The MAIN defence against duplicate bot
            # moves — enqueue is fire-and-forget, and a retry or a
            # double-click on the "nudge bot" button shouldn't make the
            # bot move twice.
            return {
                "status": "skipped",
                "reason": "stale",
                "expected_ply": expected_ply,
                "actual_ply": game.ply,
            }

        loaded = gs.load(game)

        strategy = game.bot_strategy or "weighted"
        rng = random.Random(seed) if seed is not None else None
        uci = select_move(loaded, strategy=strategy, rng=rng)
        if uci is None:
            # No legal moves. game.result should already be set, but if
            # the denormalised column drifted, re-sync it.
            gs.save(game, loaded)
            db.commit()
            return {"status": "skipped", "reason": "no legal moves"}

        # Commit — same append-and-rehydrate pattern as the move endpoint.
        # The re-load is cheap (one ply longer than the load we just did)
        # and guarantees bot-committed state is byte-identical to what a
        # human-committed move would produce.
        loaded.record.moves.append(uci)
        reloaded = load_game_record(loaded.record)
        gs.save(game, reloaded)
        db.commit()

        return {
            "status": "done",
            "game_id": game_id,
            "uci": uci,
            "ply": game.ply,
            "result": game.result,
        }
    finally:
        db.close()


# ===========================================================================
#  History evaluation
# ===========================================================================

def evaluate_game_task(game_id: str) -> dict[str, Any]:
    """Material curve over the game's full history.

    Result shape (one entry per ply, including ply 0 = start position):
      {
        "game_id": str,
        "ply": int,              # ply at which this eval was taken
        "entries": [
          {"ply": 0, "uci": None, "material": 0, "perPiece": {...}, ...},
          {"ply": 1, "uci": "e2e4", "material": 0, ...},
          ...
        ],
      }

    Cached on the Game row. If the game hasn't advanced since the last
    eval, we return the cached curve without touching the engine. The
    engine's evaluate_history is O(plies²) in the worst case (it runs
    is_in_check + game_over on every position, each of which enumerates
    all moves), so caching matters once games get long.
    """
    db = SessionLocal()
    try:
        game = db.get(Game, game_id)
        if game is None:
            return {"status": "error", "reason": "game not found"}

        # ---- cache check --------------------------------------------
        if game.eval_cache_ply == game.ply and game.eval_cache_json:
            entries = json.loads(game.eval_cache_json)
            return {
                "status": "cached",
                "game_id": game_id,
                "ply": game.ply,
                "entries": entries,
            }

        # ---- recompute ----------------------------------------------
        loaded = gs.load(game)
        eval_entries = evaluate_history(loaded)
        entries = [e.model_dump() for e in eval_entries]

        game.eval_cache_json = json.dumps(entries)
        game.eval_cache_ply = game.ply
        db.commit()

        return {
            "status": "done",
            "game_id": game_id,
            "ply": game.ply,
            "entries": entries,
        }
    finally:
        db.close()
