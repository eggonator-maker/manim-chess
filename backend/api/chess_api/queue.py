"""
Redis + RQ wiring.

Routers call `get_queue().enqueue(...)` to schedule bot/eval work.
Tests swap in a fakeredis connection (conftest patches _redis_conn).
"""

from __future__ import annotations

import redis
from rq import Queue

from .config import get_settings

_redis_conn: redis.Redis | None = None
_queue: Queue | None = None


def get_redis() -> redis.Redis:
    global _redis_conn
    if _redis_conn is None:
        _redis_conn = redis.from_url(get_settings().REDIS_URL)
    return _redis_conn


def get_queue() -> Queue:
    """Default RQ queue. Both bot-move and evaluate jobs land here —
    no need for priority tiers in the MVP, bot moves are sub-second."""
    global _queue
    if _queue is None:
        _queue = Queue("default", connection=get_redis())
    return _queue


def _reset_for_tests(conn: redis.Redis | None = None, *, sync: bool = True) -> None:
    """Test hook. If `conn` is a fakeredis, and `sync=True`, jobs run
    inline on enqueue (no separate worker process)."""
    global _redis_conn, _queue
    _redis_conn = conn
    if conn is not None:
        # is_async=False makes .enqueue() execute the task function
        # synchronously and store the result — exactly what tests want.
        _queue = Queue("default", connection=conn, is_async=not sync)
    else:
        _queue = None
