"""
RQ worker entrypoint.

  python -m chess_api.worker.run

Runs `init_db()` first so whichever of api/worker starts first creates
the schema. Then consumes the default queue forever.

Everything is configured from the same env vars the API reads — the
worker and the API share Settings (DATABASE_URL, REDIS_URL) so they
always agree on where the DB and Redis are.
"""

from __future__ import annotations

import logging
import sys

from rq import Queue, Worker

from ..config import get_settings
from ..db import init_db
from ..queue import get_redis

log = logging.getLogger("chess_api.worker")


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    settings = get_settings()
    log.info("worker starting: db=%s redis=%s",
             settings.DATABASE_URL, settings.REDIS_URL)

    init_db()

    conn = get_redis()
    # Single default queue. Bot moves are sub-second and evals are
    # infrequent, so no priority tiers needed. If evals ever get slow
    # enough to starve bot moves, split here.
    queues = [Queue("default", connection=conn)]

    # `with_scheduler=False` — we don't use RQ's delayed/repeat jobs.
    # RQ 1.x accepts the Worker constructor form; 2.x moved some kwargs
    # around, but `queues` as positional + `connection=` is stable.
    worker = Worker(queues, connection=conn)
    worker.work(with_scheduler=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
