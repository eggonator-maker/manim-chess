/**
 * Mock server boundary.
 *
 * Today these functions just reach into the local engine and return
 * synchronously (wrapped in `await sleep(0)` so callers are already
 * written against an async boundary).  When the real backend shows up,
 * only THIS file changes — the store calls
 * `await api.fetchLegalMoves(...)` either way.
 *
 * The request/response shapes are already what a WebSocket would
 * send.  The `gameId` field is currently ignored (there's only ever
 * one game in the store) but carrying it now means no callsite churn
 * later.
 */

import type { RuleSet } from "../engine/rules";
import type { GameState } from "../engine/state";
import type {
  CandidateMove,
  PieceTypeId,
  Square,
} from "../engine/types";
import { sqEq } from "../engine/types";

// ---------------------------------------------------------------------------
//  Request / response shapes
// ---------------------------------------------------------------------------

export interface LegalMovesRequest {
  gameId: string;
  square: Square;
}

export interface LegalMovesResponse {
  moves: CandidateMove[];
}

export interface ValidateMoveRequest {
  gameId: string;
  origin: Square;
  destination: Square;
  promotion: PieceTypeId | null;
}

export type ValidateMoveResponse =
  | { ok: true; move: CandidateMove }
  | { ok: false; reason: string };

// ---------------------------------------------------------------------------
//  Mock implementation
//
//  The mock needs access to the local engine to answer.  We inject it
//  via a tiny context object rather than importing the store — keeps
//  the dep arrow pointing store → api, not the other way around.
// ---------------------------------------------------------------------------

interface LocalContext {
  getState(): GameState;
  getRuleset(): RuleSet;
}

let _ctx: LocalContext | null = null;

/** Called once by the store at hydration time. */
export function bindLocalContext(ctx: LocalContext): void {
  _ctx = ctx;
}

function ctx(): LocalContext {
  if (!_ctx) throw new Error("mockApi: local context not bound");
  return _ctx;
}

const nextTick = () => new Promise<void>((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------
//  Endpoints
// ---------------------------------------------------------------------------

export async function fetchLegalMoves(
  req: LegalMovesRequest,
): Promise<LegalMovesResponse> {
  await nextTick();
  const moves = ctx().getRuleset().movesFrom(ctx().getState(), req.square);
  return { moves };
}

export async function validateMove(
  req: ValidateMoveRequest,
): Promise<ValidateMoveResponse> {
  await nextTick();
  const rules = ctx().getRuleset();
  const state = ctx().getState();

  // A move is valid iff it appears in the strict-legal set from the
  // origin square.  This is exactly how the manim interactive scene
  // validates: `if sq in self._legal_dests`.
  const legal = rules.movesFrom(state, req.origin);
  const match = legal.find(
    (c) =>
      sqEq(c.destination, req.destination) &&
      c.promotion === req.promotion,
  );

  if (!match) {
    return { ok: false, reason: "illegal move" };
  }
  return { ok: true, move: match };
}
