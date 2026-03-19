"""
Ruleset endpoints — saved custom piece bundles.

A ruleset is just a named list[PieceDefinition]. It's a template for
game creation: POST /games can reference a ruleset_id and the server
inlines those pieces into the new game's record_json. The game is
self-contained after that — deleting the ruleset won't break it.

Routes
  GET    /rulesets              — your saved rulesets
  GET    /rulesets/standard     — the reference six pieces (for the editor's
                                   "start from standard" button)
  POST   /rulesets              — save a new one
  GET    /rulesets/{id}         — one ruleset, with full pieces array
  PUT    /rulesets/{id}         — overwrite name + pieces
  DELETE /rulesets/{id}         — remove
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ValidationError
from sqlalchemy.orm import Session

from .. import game_service as gs
from ..auth import get_current_user
from ..db import get_db
from ..models import Ruleset, User

router = APIRouter(prefix="/rulesets", tags=["rulesets"])


# ---------------------------------------------------------------------------
#  Shapes
# ---------------------------------------------------------------------------

class RulesetSummary(BaseModel):
    id: str
    name: str
    piece_count: int
    # Board-size lock, if the ruleset has a starting layout. The lobby
    # uses these to disable the n/m inputs without fetching detail.
    start_n: int | None
    start_m: int | None
    created_at: str


class RulesetDetail(BaseModel):
    id: str
    name: str
    pieces: list[dict[str, Any]]
    start: dict[str, Any] | None
    start_n: int | None
    start_m: int | None
    created_at: str
    updated_at: str


class RulesetBody(BaseModel):
    name: str
    pieces: list[dict[str, Any]]
    # Optional starting layout — a PositionDefinition dict. If absent,
    # games built from this ruleset fall back to standard_start_position,
    # which requires the piece IDs to cover the standard six.
    start: dict[str, Any] | None = None
    start_n: int | None = None
    start_m: int | None = None


# ---------------------------------------------------------------------------
#  List
# ---------------------------------------------------------------------------

@router.get("", response_model=list[RulesetSummary])
def list_rulesets(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(Ruleset)
        .filter(Ruleset.owner_id == user.id)
        .order_by(Ruleset.updated_at.desc())
        .all()
    )
    out: list[RulesetSummary] = []
    for r in rows:
        pieces = json.loads(r.pieces_json)
        out.append(RulesetSummary(
            id=r.id,
            name=r.name,
            piece_count=len(pieces),
            start_n=r.start_n,
            start_m=r.start_m,
            created_at=r.created_at.isoformat(),
        ))
    return out


# ---------------------------------------------------------------------------
#  Standard pieces — read-only reference
# ---------------------------------------------------------------------------

@router.get("/standard")
def get_standard_pieces() -> dict[str, Any]:
    """The canonical six. No auth — there's nothing secret here, and the
    ruleset editor wants these before the user has necessarily logged
    in. Returned as {"pieces": [...]} for consistency with detail
    endpoints."""
    return {"pieces": gs.standard_pieces_json()}


# ---------------------------------------------------------------------------
#  Create
# ---------------------------------------------------------------------------

_STANDARD_IDS = frozenset({"P", "R", "N", "B", "Q", "K"})


def _validate_pieces(raw: list[dict[str, Any]]) -> set[str]:
    """Gate bad shapes at the boundary. Also enforces the one rule the
    engine is strict about: there must be a royal piece, otherwise
    check/mate are undefined and every game is an eventual 50-move draw.

    Returns the set of piece IDs for downstream checks.
    """
    if not raw:
        raise HTTPException(422, "Ruleset needs at least one piece")
    try:
        defs = gs.parse_pieces(raw)
    except ValidationError as e:
        raise HTTPException(422, f"Invalid piece definition: {e}")
    if not any(pd.is_royal for pd in defs):
        raise HTTPException(422, "Ruleset needs at least one royal piece")
    # ID uniqueness — the engine's piece_defs dict would silently drop
    # dupes, better to reject them loudly here.
    ids = [pd.id for pd in defs]
    if len(ids) != len(set(ids)):
        raise HTTPException(422, "Duplicate piece IDs")
    return set(ids)


def _validate_start(body: RulesetBody, piece_ids: set[str]) -> None:
    """Starting-layout checks. Two modes:

    - No layout: the ruleset will fall through to standard_start_position,
      which hardcodes P/R/N/B/Q/K. If the piece set doesn't cover those,
      the game would load with ghost pieces the engine can't move.
      Reject that combination at save time.

    - Layout present: every placement must reference a piece in this
      ruleset and sit inside the declared board. Authoring dimensions
      must be provided so games can lock to them.
    """
    if body.start is None:
        if not piece_ids >= _STANDARD_IDS:
            missing = sorted(_STANDARD_IDS - piece_ids)
            raise HTTPException(
                422,
                "Ruleset needs a starting layout "
                f"(missing standard piece IDs: {', '.join(missing)})",
            )
        return

    if body.start_n is None or body.start_m is None:
        raise HTTPException(422, "Starting layout requires start_n and start_m")

    try:
        pos = gs.parse_start(body.start)
    except ValidationError as e:
        raise HTTPException(422, f"Invalid starting layout: {e}")

    n, m = body.start_n, body.start_m
    orphans: set[str] = set()
    for pl in pos.placements:
        if pl.piece_type_id not in piece_ids:
            orphans.add(pl.piece_type_id)
        f, r = pl.square
        if not (0 <= f < n and 0 <= r < m):
            raise HTTPException(
                422,
                f"Placement at ({f},{r}) is outside the {n}×{m} board",
            )
    if orphans:
        raise HTTPException(
            422,
            f"Layout references pieces not in the ruleset: {', '.join(sorted(orphans))}",
        )


@router.post("", response_model=RulesetDetail)
def create_ruleset(
    body: RulesetBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    piece_ids = _validate_pieces(body.pieces)
    _validate_start(body, piece_ids)

    # Store the caller's JSON as-is (post-validation). We don't
    # round-trip through PieceDefinition.model_dump() because that
    # would drop any extra keys the schema tolerates but doesn't
    # model (captureResolution etc.) — the engine's extra="ignore"
    # means they're harmless, and a future engine version might read
    # them.
    has_start = body.start is not None
    rs = Ruleset(
        owner_id=user.id,
        name=body.name.strip() or "Untitled",
        pieces_json=json.dumps(body.pieces),
        start_json=json.dumps(body.start) if has_start else None,
        # Keep start_n/m in lockstep with start_json — games.py treats
        # the trio as a unit, so a stray start_n with no start_json
        # would confuse the size-lock logic.
        start_n=body.start_n if has_start else None,
        start_m=body.start_m if has_start else None,
    )
    db.add(rs)
    db.commit()
    return _detail(rs)


# ---------------------------------------------------------------------------
#  Get one
# ---------------------------------------------------------------------------

def _get_owned(db: Session, rs_id: str, user: User) -> Ruleset:
    rs = db.get(Ruleset, rs_id)
    if rs is None:
        raise HTTPException(404, "Ruleset not found")
    if rs.owner_id != user.id:
        raise HTTPException(403, "Not your ruleset")
    return rs


def _detail(rs: Ruleset) -> RulesetDetail:
    return RulesetDetail(
        id=rs.id,
        name=rs.name,
        pieces=json.loads(rs.pieces_json),
        start=json.loads(rs.start_json) if rs.start_json else None,
        start_n=rs.start_n,
        start_m=rs.start_m,
        created_at=rs.created_at.isoformat(),
        updated_at=rs.updated_at.isoformat(),
    )


@router.get("/{ruleset_id}", response_model=RulesetDetail)
def get_ruleset(
    ruleset_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _detail(_get_owned(db, ruleset_id, user))


# ---------------------------------------------------------------------------
#  Update
# ---------------------------------------------------------------------------

@router.put("/{ruleset_id}", response_model=RulesetDetail)
def update_ruleset(
    ruleset_id: str,
    body: RulesetBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rs = _get_owned(db, ruleset_id, user)
    piece_ids = _validate_pieces(body.pieces)
    _validate_start(body, piece_ids)
    has_start = body.start is not None
    rs.name = body.name.strip() or rs.name
    rs.pieces_json = json.dumps(body.pieces)
    rs.start_json = json.dumps(body.start) if has_start else None
    rs.start_n = body.start_n if has_start else None
    rs.start_m = body.start_m if has_start else None
    db.commit()
    return _detail(rs)


# ---------------------------------------------------------------------------
#  Delete
# ---------------------------------------------------------------------------

@router.delete("/{ruleset_id}")
def delete_ruleset(
    ruleset_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rs = _get_owned(db, ruleset_id, user)
    db.delete(rs)
    db.commit()
    return {"ok": True}
