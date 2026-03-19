"""
WebSocket connection manager — lobby events.

Single in-memory registry of open connections, keyed by user_id so we
can send targeted events ("your match request was accepted, game is X")
as well as broadcasts ("match request list changed, refetch").

In-memory means this only works with one API process. Dev-compose runs
one uvicorn worker, so that's fine. Horizontal scaling would need a
Redis pubsub fanout: each process subscribes to a channel, publishes on
state changes, broadcasts to its local connections on receive. That's a
~40-line refactor of this module and nothing else changes.

Thread safety: FastAPI runs WebSocket handlers on the event loop, so
all connect/disconnect/send calls happen on one thread. No locks needed.
HTTP routes that want to emit WS events must be `async def` so they can
`await manager.broadcast()` — the sync-route alternative (spawn a task
with `asyncio.get_event_loop().create_task()`) works but swallows
exceptions silently.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from typing import Any

from fastapi import WebSocket

log = logging.getLogger(__name__)


class LobbyConnectionManager:
    """Fan-out WS sender. One instance per process, module-global."""

    def __init__(self) -> None:
        # user_id → set of sockets. A user can have the lobby open in
        # two tabs; both should hear events.
        self._conns: dict[str, set[WebSocket]] = defaultdict(set)

    async def connect(self, ws: WebSocket, user_id: str) -> None:
        await ws.accept()
        self._conns[user_id].add(ws)
        log.info("ws connected: user=%s (total conns=%d)",
                 user_id, sum(len(s) for s in self._conns.values()))

    def disconnect(self, ws: WebSocket, user_id: str) -> None:
        self._conns[user_id].discard(ws)
        if not self._conns[user_id]:
            del self._conns[user_id]

    async def broadcast(self, event: dict[str, Any]) -> None:
        """Send to every connected user. Dead sockets are dropped."""
        # Snapshot the target list — disconnect() mutates _conns and we
        # don't want to skip sockets or double-send if the dict shifts
        # mid-iteration.
        targets = [(uid, ws) for uid, sockets in self._conns.items() for ws in sockets]
        for uid, ws in targets:
            try:
                await ws.send_json(event)
            except Exception:
                # Send failed — connection is dead but we never got the
                # disconnect event (client crashed, network dropped
                # between frames). Clean it up now.
                self.disconnect(ws, uid)

    async def send_to(self, user_id: str, event: dict[str, Any]) -> None:
        """Send to one user's connections only."""
        for ws in list(self._conns.get(user_id, ())):
            try:
                await ws.send_json(event)
            except Exception:
                self.disconnect(ws, user_id)


# Module-global instance. Routers import this directly.
lobby = LobbyConnectionManager()
