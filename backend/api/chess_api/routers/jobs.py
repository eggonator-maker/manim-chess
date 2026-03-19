"""
Async job endpoints — kick off bot moves / history evals, poll status.

Bot moves are usually auto-enqueued by POST /games/{id}/move when the
opponent is a bot, so POST /bot-move here is mostly for "nudge a stuck
game". Evals are always user-initiated (the History page requests one
when you open it).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from rq.job import Job
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db import get_db
from ..models import Game, User
from ..queue import get_queue, get_redis
from .schemas import JobEnqueued, JobStatus

router = APIRouter(tags=["jobs"])


@router.post("/games/{game_id}/evaluate", response_model=JobEnqueued)
def request_evaluation(
    game_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Queue an evaluate_history job. Result is the material-over-time
    curve. The worker caches on the Game row, so repeated requests at
    the same ply return the cached result without recomputation."""
    game = db.get(Game, game_id)
    if game is None:
        raise HTTPException(404, "game not found")
    job = get_queue().enqueue(
        "chess_api.worker.tasks.evaluate_game_task",
        game.id,
        job_timeout=120,
        result_ttl=600,
    )
    return JobEnqueued(job_id=job.id)


@router.post("/games/{game_id}/bot-move", response_model=JobEnqueued)
def request_bot_move(
    game_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Manually enqueue a bot move. Normally you don't call this — the
    move endpoint auto-enqueues. Useful if a bot job failed and the
    game is stuck waiting."""
    game = db.get(Game, game_id)
    if game is None:
        raise HTTPException(404, "game not found")
    if game.result is not None:
        raise HTTPException(400, f"game is over: {game.result}")
    job = get_queue().enqueue(
        "chess_api.worker.tasks.bot_move_task",
        game.id,
        game.ply,
        job_timeout=60,
        result_ttl=300,
    )
    return JobEnqueued(job_id=job.id)


@router.get("/jobs/{job_id}", response_model=JobStatus)
def job_status(
    job_id: str,
    user: User = Depends(get_current_user),
):
    """Poll a job. Returns status + result (if finished). RQ statuses
    map almost directly: queued/started/finished/failed. If the job
    id is unknown (expired or never existed) we return "unknown"
    rather than 404 — simpler for the frontend's poll loop to handle
    one shape."""
    try:
        job = Job.fetch(job_id, connection=get_redis())
    except Exception:
        return JobStatus(job_id=job_id, status="unknown", result=None)

    status = job.get_status(refresh=False)
    # RQ's status strings are a near-match; normalise "deferred" etc.
    # into "queued" so the frontend only handles four cases.
    mapped = {
        "queued": "queued",
        "started": "started",
        "finished": "finished",
        "failed": "failed",
    }.get(status, "queued")

    # Sync-mode (tests) executes inline and sets the result immediately,
    # but the status can stay "queued" — trust the result if present.
    # `return_value()` is RQ ≥1.12's replacement for the deprecated
    # `.result` property; it takes a `refresh` kwarg we don't need here.
    result = job.return_value()
    if result is not None and mapped not in ("finished", "failed"):
        mapped = "finished"

    return JobStatus(job_id=job_id, status=mapped, result=result)
