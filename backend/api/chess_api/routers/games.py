"""
Game endpoints — the core of the API.

Routes
  POST   /games                     — create (topology, size, optional ruleset)
  GET    /games                     — list this user's games (both seats)
  GET    /games/{id}                — full state dump (record + derived position)
  POST   /games/{id}/legal-moves    — moves from one square (for highlighting)
  POST   /games/{id}/move           — validate + commit a move
  DELETE /games/{id}                — delete (owner only)

Every endpoint except POST /games loads the game row, hydrates through
game_service.load(), acts, and (for mutations) writes back through
game_service.save(). That replay-based hydration means the DB's
record_json is ALWAYS the source of truth — no state column to drift.

Seat checks: any user who's in either seat can read the game; only the
user whose turn it is can move. An open seat (NULL) lets anyone move
for that colour — so a game with both seats open is a public sandbox.
"""

from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import or_
from sqlalchemy.orm import Session

from .. import game_service as gs
from ..auth import get_current_user
from ..db import get_db
from ..models import BOT_SENTINEL, Game, Ruleset, User

router = APIRouter(prefix="/games", tags=["games"])


# ---------------------------------------------------------------------------
#  Bot enqueue — shared by create (bot plays white) and move (bot replies)
# ---------------------------------------------------------------------------

def _maybe_enqueue_bot(game: Game, loaded) -> str | None:
    """If the side to move is a bot, enqueue a bot_move job and return
    its job id. Best-effort: a dead Redis logs a warning but doesn't
    block the HTTP response — the human's move (or the game creation)
    should succeed regardless. Fallback is the manual nudge endpoint.
    """
    if game.result is not None:
        return None
    seat = _seat_for_turn(loaded, game)
    if seat != BOT_SENTINEL:
        return None
    try:
        from ..queue import get_queue  # deferred — redis lib import is heavy
        job = get_queue().enqueue(
            "chess_api.worker.tasks.bot_move_task",
            game.id,
            game.ply,
            job_timeout=60,
            result_ttl=300,
        )
        return job.id
    except Exception as e:  # noqa: BLE001 — Redis down, misconfigured, etc.
        import logging
        logging.getLogger(__name__).warning(
            "bot enqueue failed for game=%s: %s", game.id, e,
        )
        return None


# ===========================================================================
#  Create
# ===========================================================================

class CreateGameRequest(BaseModel):
    # Which topology. Matches chess_engine.TopologyId minus "mobius"
    # (not implemented — the engine throws NotImplementedError).
    topology: Literal["flat", "cylinder", "torus"] = "flat"
    n: int = Field(8, ge=4, le=16)
    m: int | None = Field(None, ge=4, le=16)

    # What colour the creator plays. The other seat stays NULL (open
    # for a second human) unless play_vs_bot is set.
    creator_plays: Literal["white", "black"] = "white"

    # Bot seat — deferred until the worker lands, but accept the knob
    # now so the frontend contract doesn't churn. If set, the other
    # seat is marked BOT_SENTINEL; actual bot moves do nothing until
    # the worker exists.
    play_vs_bot: bool = False
    bot_strategy: Literal["random", "weighted", "greedy"] | None = None

    # Custom pieces. EXACTLY ONE of these should be set, or neither
    # (→ standard six). Both set → 400.
    #   - ruleset_id: load a saved Ruleset row, inline its pieces
    #   - pieces: raw PieceDefinition dicts, validated via pydantic
    ruleset_id: str | None = None
    pieces: list[dict[str, Any]] | None = None


class CreateGameResponse(BaseModel):
    id: str
    # Echo back the full state so the frontend can hydrate immediately
    # without a second round trip.
    state: dict[str, Any]


@router.post("", response_model=CreateGameResponse)
def create_game(
    req: CreateGameRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # ---- resolve pieces + start -------------------------------------
    if req.ruleset_id and req.pieces:
        raise HTTPException(400, "Specify ruleset_id OR pieces, not both")

    piece_defs = None
    start = None
    n, m = req.n, req.m
    if req.ruleset_id:
        rs = db.get(Ruleset, req.ruleset_id)
        if rs is None:
            raise HTTPException(404, "Ruleset not found")
        # Ruleset ownership is read-enforced only in the rulesets router;
        # here we let you START a game with anyone's public ruleset.
        # Games are self-contained (record_json inlines the pieces) so
        # deleting the ruleset later doesn't break the game.
        piece_defs = gs.parse_pieces(json.loads(rs.pieces_json))
        if rs.start_json:
            # Layouted ruleset → board dimensions are locked. Accept
            # matching or omitted n/m; reject mismatches so a 6×6
            # layout doesn't silently land on an 8×8 board with
            # everything crammed in a corner.
            if "n" in req.model_fields_set and req.n != rs.start_n:
                raise HTTPException(
                    400,
                    f"Ruleset '{rs.name}' is locked to {rs.start_n}×{rs.start_m}",
                )
            if "m" in req.model_fields_set and req.m is not None and req.m != rs.start_m:
                raise HTTPException(
                    400,
                    f"Ruleset '{rs.name}' is locked to {rs.start_n}×{rs.start_m}",
                )
            n, m = rs.start_n, rs.start_m  # type: ignore[assignment]
            start = gs.parse_start(json.loads(rs.start_json))
    elif req.pieces:
        try:
            piece_defs = gs.parse_pieces(req.pieces)
        except ValidationError as e:
            raise HTTPException(422, f"Invalid piece definitions: {e}")

    # ---- build the record -------------------------------------------
    try:
        record = gs.build_record(req.topology, n, m, piece_defs, start)
    except ValueError as e:
        raise HTTPException(400, str(e))

    # Sanity check: hydrate it once before we commit, so a busted
    # custom ruleset (e.g. bad start position — piece off-board)
    # surfaces here as a 400 rather than on the first move.
    from chess_engine import load_game_record
    try:
        loaded = load_game_record(record)
    except Exception as e:
        raise HTTPException(400, f"Game record failed to load: {e}")

    # ---- seats ------------------------------------------------------
    white_id = black_id = None
    if req.creator_plays == "white":
        white_id = user.id
        if req.play_vs_bot:
            black_id = BOT_SENTINEL
    else:
        black_id = user.id
        if req.play_vs_bot:
            white_id = BOT_SENTINEL

    # ---- persist ----------------------------------------------------
    game = Game(
        white_user_id=white_id,
        black_user_id=black_id,
        bot_strategy=req.bot_strategy if req.play_vs_bot else None,
        record_json=record.model_dump_json(by_alias=True, exclude_none=True),
        ply=0,
        result=None,
    )
    db.add(game)
    db.commit()

    # If the creator chose black and asked for a bot, the bot is white
    # and moves FIRST. Enqueue now so the game isn't waiting on nothing.
    _maybe_enqueue_bot(game, loaded)

    return CreateGameResponse(id=game.id, state=gs.dump_state(loaded))


# ===========================================================================
#  List
# ===========================================================================

class GameSummary(BaseModel):
    id: str
    board_name: str
    topology: str
    ply: int
    result: str | None
    your_seat: Literal["white", "black"] | None
    created_at: str


@router.get("", response_model=list[GameSummary])
def list_games(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Games where the user is in either seat. Open-seat games (NULL)
    # aren't listed here — they'd show up for everyone, which is noise.
    # If we want a "public lobby" view later that's its own endpoint.
    rows = (
        db.query(Game)
        .filter(or_(Game.white_user_id == user.id, Game.black_user_id == user.id))
        .order_by(Game.updated_at.desc())
        .all()
    )
    out: list[GameSummary] = []
    for g in rows:
        # Cheap parse — we only need board metadata, not the full hydration.
        rec = json.loads(g.record_json)
        board = rec.get("board", {})
        seat = None
        if g.white_user_id == user.id:
            seat = "white"
        elif g.black_user_id == user.id:
            seat = "black"
        out.append(GameSummary(
            id=g.id,
            board_name=board.get("name", "?"),
            topology=board.get("topology", "?"),
            ply=g.ply,
            result=g.result,
            your_seat=seat,
            created_at=g.created_at.isoformat(),
        ))
    return out


# ===========================================================================
#  Get state
# ===========================================================================

def _get_game_or_404(db: Session, game_id: str) -> Game:
    g = db.get(Game, game_id)
    if g is None:
        raise HTTPException(404, "Game not found")
    return g


def _check_read_access(game: Game, user: User) -> None:
    """A user can read a game if they're in either seat, OR if at least
    one seat is open (NULL). Bot seats count as occupied."""
    seats = {game.white_user_id, game.black_user_id}
    if user.id in seats:
        return
    if None in seats:
        return
    raise HTTPException(403, "Not a participant in this game")


@router.get("/{game_id}")
def get_game(
    game_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    game = _get_game_or_404(db, game_id)
    _check_read_access(game, user)
    loaded = gs.load(game)
    state = gs.dump_state(loaded)
    # Tack on seat info so the frontend knows which moves it's allowed
    # to submit without a separate whoami round-trip.
    state["seats"] = {
        "white": game.white_user_id,
        "black": game.black_user_id,
        "yourSeat": (
            "white" if game.white_user_id == user.id else
            "black" if game.black_user_id == user.id else
            None
        ),
    }
    state["id"] = game.id
    return state


# ===========================================================================
#  Legal moves from one square
# ===========================================================================

class LegalMovesRequest(BaseModel):
    # [file, rank] — same tuple convention as everywhere else.
    # Accepting a LIST because JSON has no tuples; pydantic coerces.
    square: tuple[int, int]


@router.post("/{game_id}/legal-moves")
def legal_moves(
    game_id: str,
    req: LegalMovesRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """All strictly-legal moves for the piece on `req.square`.

    This is the highlighting endpoint — the frontend calls it on piece
    selection to draw the green dots. It does NOT enforce seat
    ownership: you're allowed to see what moves your opponent's pieces
    could make (that's just reading the position).
    """
    game = _get_game_or_404(db, game_id)
    _check_read_access(game, user)
    loaded = gs.load(game)

    moves = loaded.ruleset.moves_from(loaded.state, req.square)
    return {"moves": [gs.dump_candidate_move(m) for m in moves]}


# ===========================================================================
#  Play a move
# ===========================================================================

class MoveRequest(BaseModel):
    # Frontend sends coords, not UCI — avoids nf/nr context in the
    # notation layer. We convert to UCI server-side for the record.
    origin: tuple[int, int]
    destination: tuple[int, int]
    promotion: str | None = None


def _seat_for_turn(loaded, game: Game) -> str | None:
    """Who holds the seat for the side to move?"""
    from chess_engine import Color
    if loaded.state.turn is Color.WHITE:
        return game.white_user_id
    return game.black_user_id


@router.post("/{game_id}/move")
def make_move(
    game_id: str,
    req: MoveRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    game = _get_game_or_404(db, game_id)
    _check_read_access(game, user)

    if game.result is not None:
        raise HTTPException(409, f"Game is over ({game.result})")

    loaded = gs.load(game)

    # ---- seat check -------------------------------------------------
    # The user can move if:
    #   - they hold the seat for the side to move, OR
    #   - that seat is open (NULL) — sandbox/hotseat mode
    seat_holder = _seat_for_turn(loaded, game)
    if seat_holder is not None and seat_holder != user.id:
        # seat_holder might be BOT_SENTINEL. That's still "not you".
        raise HTTPException(403, "Not your turn")

    # ---- legality check ---------------------------------------------
    # Same validation as the mock API: a move is legal iff it appears
    # in the strict-legal set from the origin square with matching
    # destination+promotion.
    candidates = loaded.ruleset.moves_from(loaded.state, req.origin)
    match = next(
        (c for c in candidates
         if c.destination == req.destination
         and c.promotion == req.promotion),
        None,
    )
    if match is None:
        return {"ok": False, "reason": "illegal move"}

    # ---- commit -----------------------------------------------------
    # Append the UCI to record.moves, re-hydrate to get the new state
    # (we could also apply_move() and update in-place but re-hydration
    # after a one-element append is the same code path as the initial
    # load — one fewer way for drift to creep in).
    from chess_engine import load_game_record, move_to_uci
    uci = move_to_uci(match.origin, match.destination, match.promotion)
    loaded.record.moves.append(uci)
    reloaded = load_game_record(loaded.record)

    gs.save(game, reloaded)
    db.commit()

    # If the opponent is a bot, kick off its reply now. The frontend's
    # poll loop will pick up the result.
    bot_job_id = _maybe_enqueue_bot(game, reloaded)

    return {
        "ok": True,
        "move": gs.dump_candidate_move(match),
        "uci": uci,
        "state": gs.dump_state(reloaded),
        "botJobId": bot_job_id,
    }


# ===========================================================================
#  Delete
# ===========================================================================

@router.delete("/{game_id}")
def delete_game(
    game_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    game = _get_game_or_404(db, game_id)
    # Only the creator (whoever's in a seat) can delete. If both seats
    # are open — shouldn't happen from the create flow — nobody can
    # delete it, which is a weird corner but harmless.
    if user.id not in {game.white_user_id, game.black_user_id}:
        raise HTTPException(403, "Not your game")
    db.delete(game)
    db.commit()
    return {"ok": True}
