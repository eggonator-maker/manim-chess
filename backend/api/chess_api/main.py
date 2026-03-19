"""
FastAPI app factory.

Lifespan hook creates the schema on startup (idempotent — worker
might have beaten us to it). Routers are mounted under /api so the
frontend's nginx can proxy by prefix.
"""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import get_settings
from .db import init_db
from .routers import auth, games, jobs, matchmaking, rulesets


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(title="Geometry Chess API", lifespan=lifespan)

settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router, prefix="/api")
app.include_router(games.router, prefix="/api")
app.include_router(rulesets.router, prefix="/api")
app.include_router(jobs.router, prefix="/api")
# Matchmaking router carries BOTH /api/matchmaking (HTTP) and /ws/lobby
# (WebSocket). We mount with no prefix and put the /api prefix on the
# HTTP paths inside the router, so the WS path stays at /ws/* where the
# vite proxy expects it.  Simpler alternative — mount under /api and
# have the frontend connect to /api/ws/lobby — but keeping HTTP under
# /api and WS under /ws makes the proxy rules cleaner.
app.include_router(matchmaking.router)


@app.get("/healthz")
def healthz():
    """Liveness probe — no DB, no Redis, just "is the process up"."""
    return {"ok": True}
