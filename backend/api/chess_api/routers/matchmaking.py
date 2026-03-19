"""
Matchmaking — open game proposals in the lobby.

Flow:
  1. Alice posts a match request (topology, size, ruleset, her seat).
  2. Everyone else in the lobby sees it (WS broadcast "match.created").
  3. Bob accepts → a Game is created with both seated, request deleted.
  4. Both alice and bob get a targeted "match.accepted" WS event with
     the new game id. Their frontends navigate.
  5. Everyone else's lobby refetches (WS broadcast "match.removed").

Routes
  POST   /matchmaking            — create a request
  GET    /matchmaking            — list open requests
  POST   /matchmaking/{id}/accept — accept → creates game
  DELETE /matchmaking/{id}       — cancel own request
  WS     /ws/lobby               — event stream

WS auth: the browser WebSocket API can't set custom headers, so we
can't reuse the X-User-Id / Authorization-bearer mechanism. Instead we
pass creds as query params: ?userId=alice (dev mode) or ?token=xxx
(token mode). Same trust model, different transport.
"""

from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import game_service as gs
from ..auth import _get_or_create_dev_user, get_current_user
from ..config import Settings, get_settings
from ..db import SessionLocal, get_db
from ..models import Game, MatchRequest, Ruleset, User
from ..ws import lobby

router = APIRouter(tags=["matchmaking"])


# ===========================================================================
#  Wire shapes
# ===========================================================================

class MatchRequestIn(BaseModel):
    topology: Literal["flat", "cylinder", "torus"] = "flat"
    n: int = Field(8, ge=4, le=16)
    m: int | None = Field(None, ge=4, le=16)
    creator_plays: Literal["white", "black"] = "white"
    ruleset_id: str | None = None


class MatchRequestOut(BaseModel):
    id: str
    creator_id: str
    creator_name: str
    creator_plays: Literal["white", "black"]
    topology: str
    n: int
    m: int | None
    ruleset_id: str | None
    ruleset_name: str | None
    created_at: str
    # Convenience for the frontend — is this YOUR request (show
    # cancel instead of join).
    yours: bool


def _dump(req: MatchRequest, *, viewer_id: str) -> MatchRequestOut:
    return MatchRequestOut(
        id=req.id,
        creator_id=req.creator_id,
        creator_name=req.creator_name,
        creator_plays=req.creator_plays,  # type: ignore[arg-type]
        topology=req.topology,
        n=req.n,
        m=req.m,
        ruleset_id=req.ruleset_id,
        ruleset_name=req.ruleset_name,
        created_at=req.created_at.isoformat(),
        yours=(req.creator_id == viewer_id),
    )


# ===========================================================================
#  Create
# ===========================================================================

@router.post("/api/matchmaking", response_model=MatchRequestOut)
async def create_match_request(
    body: MatchRequestIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Validate the ruleset id if given — we want to fail at request
    # time, not at accept time. Also snapshot its name for the lobby.
    ruleset_name: str | None = None
    n, m = body.n, body.m
    if body.ruleset_id:
        rs = db.get(Ruleset, body.ruleset_id)
        if rs is None:
            raise HTTPException(404, "Ruleset not found")
        ruleset_name = rs.name
        if rs.start_json:
            # Layouted ruleset locks dimensions — reject mismatches now
            # so bob doesn't see a config in the lobby that'll fail
            # when he clicks Join.
            if "n" in body.model_fields_set and body.n != rs.start_n:
                raise HTTPException(
                    400,
                    f"Ruleset '{rs.name}' is locked to {rs.start_n}×{rs.start_m}",
                )
            if "m" in body.model_fields_set and body.m is not None and body.m != rs.start_m:
                raise HTTPException(
                    400,
                    f"Ruleset '{rs.name}' is locked to {rs.start_n}×{rs.start_m}",
                )
            n, m = rs.start_n, rs.start_m  # type: ignore[assignment]

    req = MatchRequest(
        creator_id=user.id,
        creator_name=user.username,
        creator_plays=body.creator_plays,
        topology=body.topology,
        n=n,
        m=m,
        ruleset_id=body.ruleset_id,
        ruleset_name=ruleset_name,
    )
    db.add(req)
    db.commit()

    out = _dump(req, viewer_id=user.id)

    # Broadcast AFTER commit — if the db write failed we'd have told
    # everyone about a request that doesn't exist.
    # We broadcast the full payload so listeners can insert into their
    # local list without an immediate refetch (they'll refetch anyway
    # as a consistency net, but the optimistic insert is snappier).
    await lobby.broadcast({
        "type": "match.created",
        "request": out.model_dump(),
    })

    return out


# ===========================================================================
#  List
# ===========================================================================

@router.get("/api/matchmaking", response_model=list[MatchRequestOut])
def list_match_requests(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = db.query(MatchRequest).order_by(MatchRequest.created_at.desc()).all()
    return [_dump(r, viewer_id=user.id) for r in rows]


# ===========================================================================
#  Accept
# ===========================================================================

class AcceptResponse(BaseModel):
    game_id: str
    your_seat: Literal["white", "black"]


@router.post("/api/matchmaking/{request_id}/accept", response_model=AcceptResponse)
async def accept_match_request(
    request_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.get(MatchRequest, request_id)
    if req is None:
        # Already accepted by someone else, or cancelled. The frontend
        # should refetch on this 404 and see it's gone.
        raise HTTPException(404, "Match request not found (already taken?)")
    if req.creator_id == user.id:
        raise HTTPException(400, "Can't accept your own request")

    # ---- resolve pieces (same pattern as games.create_game) ---------
    piece_defs = None
    start = None
    if req.ruleset_id:
        rs = db.get(Ruleset, req.ruleset_id)
        if rs is None:
            # Ruleset was deleted between request creation and accept.
            # Stale request — drop it so nobody else trips on it.
            db.delete(req)
            db.commit()
            await lobby.broadcast({"type": "match.removed", "request_id": request_id})
            raise HTTPException(410, "Ruleset was deleted; request cancelled")
        piece_defs = gs.parse_pieces(json.loads(rs.pieces_json))
        if rs.start_json:
            start = gs.parse_start(json.loads(rs.start_json))
            # Dimensions were locked in at request-create time; req.n/m
            # already carry the ruleset's values. No mismatch check
            # needed here.

    # ---- build + hydrate the game record ----------------------------
    try:
        record = gs.build_record(req.topology, req.n, req.m, piece_defs, start)
    except ValueError as e:
        raise HTTPException(400, str(e))

    # ---- seat assignment --------------------------------------------
    if req.creator_plays == "white":
        white_id, black_id = req.creator_id, user.id
        your_seat: Literal["white", "black"] = "black"
    else:
        white_id, black_id = user.id, req.creator_id
        your_seat = "white"

    # ---- persist the game -------------------------------------------
    game = Game(
        white_user_id=white_id,
        black_user_id=black_id,
        bot_strategy=None,
        record_json=record.model_dump_json(by_alias=True, exclude_none=True),
        ply=0,
        result=None,
    )
    db.add(game)
    # Delete the request in the SAME transaction as the game insert.
    # If two users hit accept simultaneously, the second delete is a
    # no-op and the second commit sees a stale request row — SQLite's
    # default isolation handles this by making the second see no row
    # to delete, which we'd catch at the top. Not airtight (there's a
    # window between the `db.get` and the `db.delete`) but races at
    # human-click speed on a single sqlite file are implausible. A
    # real fix is a `SELECT ... FOR UPDATE` in postgres.
    db.delete(req)
    db.commit()

    # ---- notify both players, then everyone else --------------------
    # Targeted events go out first so alice and bob navigate before
    # the broadcast triggers their lobby refetches (which would be
    # wasted since they're leaving the lobby anyway).
    accepted_event = {
        "type": "match.accepted",
        "request_id": request_id,
        "game_id": game.id,
        "white_user_id": white_id,
        "black_user_id": black_id,
    }
    await lobby.send_to(req.creator_id, accepted_event)
    await lobby.send_to(user.id, accepted_event)
    await lobby.broadcast({
        "type": "match.removed",
        "request_id": request_id,
    })

    return AcceptResponse(game_id=game.id, your_seat=your_seat)


# ===========================================================================
#  Cancel
# ===========================================================================

@router.delete("/api/matchmaking/{request_id}")
async def cancel_match_request(
    request_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.get(MatchRequest, request_id)
    if req is None:
        raise HTTPException(404, "Match request not found")
    if req.creator_id != user.id:
        raise HTTPException(403, "Not your request")

    db.delete(req)
    db.commit()

    await lobby.broadcast({
        "type": "match.removed",
        "request_id": request_id,
    })

    return {"ok": True}


# ===========================================================================
#  WebSocket — lobby event stream
# ===========================================================================

def _authenticate_ws(
    db: Session, settings: Settings, user_id: str | None, token: str | None,
) -> User:
    """WS-flavoured auth. Same trust model as the HTTP dependency but
    reads query params instead of headers (browser WS API limitation).

    Does NOT log a LoginEvent — this is a long-lived connection, not a
    request, and we'd flood the table.
    """
    if settings.AUTH_MODE == "dev":
        return _get_or_create_dev_user(db, user_id or "guest")
    # token mode
    if not token:
        raise HTTPException(401, "Missing token")
    user = db.query(User).filter(User.token == token).one_or_none()
    if user is None:
        raise HTTPException(401, "Invalid token")
    return user


@router.websocket("/ws/lobby")
async def lobby_ws(
    ws: WebSocket,
    # Dev mode: ?userId=alice. Token mode: ?token=xxx. Both optional
    # so one handler serves both modes — the _authenticate_ws picks.
    userId: str | None = Query(None),
    token: str | None = Query(None),
):
    settings = get_settings()
    # Manual session — Depends(get_db) doesn't work for WebSocket
    # routes (no request/response cycle to hang the generator cleanup
    # on). We hold the session only for the auth lookup, then close it
    # before the long-lived receive loop — otherwise we'd pin a DB
    # connection for the lifetime of every open tab.
    db = SessionLocal()
    try:
        try:
            user = _authenticate_ws(db, settings, userId, token)
            uid = user.id  # capture before closing the session
            # Dev-mode auth may have CREATED the user row (first time
            # this username appeared). Commit it — otherwise the row
            # rolls back on session close, and the next HTTP request
            # with the same username creates a DIFFERENT user with a
            # DIFFERENT uuid. The socket would be registered under a
            # ghost uid that `send_to(creator_id, …)` never targets.
            db.commit()
        except HTTPException:
            # Can't send a 401 on a WS — close with a policy-violation
            # code instead. Frontend's onclose handler checks for this.
            await ws.close(code=1008)
            return
        finally:
            db.close()

        await lobby.connect(ws, uid)
        try:
            # The server only PUSHES on this connection — clients don't
            # send anything meaningful. But we need a receive loop to
            # detect disconnect. Any inbound frame is ignored.
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            pass
    finally:
        # `uid` might not be bound if auth threw before assignment.
        # That path returns early above, so we only reach here if we
        # connected — guard anyway.
        try:
            lobby.disconnect(ws, uid)  # type: ignore[possibly-undefined]
        except NameError:
            pass
