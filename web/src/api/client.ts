/**
 * HTTP client — the real backend boundary.
 *
 * Replaces mockApi.ts.  Same request/response shapes where they
 * overlap (LegalMoves, ValidateMove) so the store's callsites don't
 * change.  Auth header is pulled from authStore on every call — no
 * explicit token plumbing in the callers.
 *
 * Error handling: non-2xx responses throw an `ApiError` with the
 * server's detail string.  Callers that want graceful degradation
 * (e.g. move rejection) should catch it; callers that just want to
 * crash (e.g. game hydration) can let it propagate.
 *
 * Base URL: in dev, the vite proxy forwards /api/* to the backend, so
 * we use bare-relative paths and avoid CORS entirely.  In production,
 * nginx does the same.  Setting VITE_API_BASE overrides if you're
 * running the backend on a separate origin.
 */

import type { CandidateMove, PieceTypeId, Square } from "../engine/types";
import type { GameRecord, PieceDefinition, PositionDefinition } from "../schemas";

// ---------------------------------------------------------------------------
//  Config
// ---------------------------------------------------------------------------

const API_BASE = import.meta.env.VITE_API_BASE ?? "/api";

/** Auth header producer — set once by authStore, read on every fetch. */
let _authHeaders: () => Record<string, string> = () => ({});

export function setAuthHeaderSource(fn: () => Record<string, string>): void {
  _authHeaders = fn;
}

// ---------------------------------------------------------------------------
//  Low-level fetch
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ..._authHeaders(),
  };

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    // FastAPI error shape: { detail: string } or { detail: [...] } for 422.
    let msg = `${res.status} ${res.statusText}`;
    try {
      const err = await res.json();
      if (typeof err.detail === "string") msg = err.detail;
      else if (err.detail) msg = JSON.stringify(err.detail);
    } catch {
      /* body wasn't JSON — keep the status line */
    }
    throw new ApiError(res.status, msg);
  }

  // 204/empty responses → undefined.  We don't have any yet but this
  // saves a crash if a future DELETE returns no body.
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const get  = <T>(p: string)            => request<T>("GET", p);
const post = <T>(p: string, b: unknown) => request<T>("POST", p, b);
const put  = <T>(p: string, b: unknown) => request<T>("PUT", p, b);
const del  = <T>(p: string)            => request<T>("DELETE", p);

// ===========================================================================
//  Auth
// ===========================================================================

export interface AuthResponse {
  id: string;
  username: string;
  /** null in dev mode, opaque bearer string in token mode. */
  token: string | null;
}

export const login = (username: string, password: string) =>
  post<AuthResponse>("/auth/login", { username, password });

export const register = (username: string, password: string) =>
  post<AuthResponse>("/auth/register", { username, password });

export const me = () => get<{ id: string; username: string }>("/auth/me");

// ===========================================================================
//  Games
// ===========================================================================

/** What GET /games/{id} returns — full record plus derived state. */
export interface GameState {
  id: string;
  record: GameRecord;
  ply: number;
  turn: "white" | "black";
  position: {
    turn: "white" | "black";
    placements: Array<{
      square: [number, number];
      pieceTypeId: string;
      color: "white" | "black";
      facing?: [number, number];
      hasMoved?: boolean;
    }>;
  };
  inCheck: boolean;
  gameOver: "checkmate" | "stalemate" | "insufficient-material" | null;
  seats: {
    white: string | null;
    black: string | null;
    yourSeat: "white" | "black" | null;
  };
}

export interface CreateGameOptions {
  topology?: "flat" | "cylinder" | "torus";
  n?: number;
  m?: number;
  creator_plays?: "white" | "black";
  play_vs_bot?: boolean;
  bot_strategy?: "random" | "weighted" | "greedy";
  /** One of ruleset_id / pieces / neither. */
  ruleset_id?: string;
  pieces?: PieceDefinition[];
}

export const createGame = (opts: CreateGameOptions = {}) =>
  post<{ id: string; state: Omit<GameState, "id" | "seats"> }>("/games", opts);

export const getGame = (gameId: string) =>
  get<GameState>(`/games/${gameId}`);

export interface GameSummary {
  id: string;
  board_name: string;
  topology: string;
  ply: number;
  result: string | null;
  your_seat: "white" | "black" | null;
  created_at: string;
}

export const listGames = () => get<GameSummary[]>("/games");

export const deleteGame = (gameId: string) =>
  del<{ ok: boolean }>(`/games/${gameId}`);

// ---------------------------------------------------------------------------
//  Legal moves / make move — shapes mirror the old mockApi contract so
//  the gameStore selection FSM doesn't have to change.
// ---------------------------------------------------------------------------

export interface LegalMovesRequest {
  gameId: string;
  square: Square;
}

export interface LegalMovesResponse {
  moves: CandidateMove[];
}

export async function fetchLegalMoves(
  req: LegalMovesRequest,
): Promise<LegalMovesResponse> {
  return post<LegalMovesResponse>(`/games/${req.gameId}/legal-moves`, {
    square: req.square,
  });
}

export interface ValidateMoveRequest {
  gameId: string;
  origin: Square;
  destination: Square;
  promotion: PieceTypeId | null;
}

/** Matches the old mockApi shape with one addition: on success the
 *  server also returns the new state, so the store can hydrate
 *  straight from the response instead of doing its own applyMove +
 *  hoping client and server agree. */
export type ValidateMoveResponse =
  | { ok: true; move: CandidateMove; uci: string; state: Omit<GameState, "id" | "seats"> }
  | { ok: false; reason: string };

export async function validateMove(
  req: ValidateMoveRequest,
): Promise<ValidateMoveResponse> {
  return post<ValidateMoveResponse>(`/games/${req.gameId}/move`, {
    origin: req.origin,
    destination: req.destination,
    promotion: req.promotion,
  });
}

// ===========================================================================
//  Rulesets
// ===========================================================================

export interface RulesetSummary {
  id: string;
  name: string;
  piece_count: number;
  /** Non-null when the ruleset has a saved starting layout — the lobby
   *  uses these to lock the n/m inputs. */
  start_n: number | null;
  start_m: number | null;
  created_at: string;
}

export interface RulesetDetail {
  id: string;
  name: string;
  pieces: PieceDefinition[];
  start: PositionDefinition | null;
  start_n: number | null;
  start_m: number | null;
  created_at: string;
  updated_at: string;
}

/** Create/update body. The name+pieces are required; the layout trio
 *  is optional as a unit. Using an options object rather than
 *  positional args because the list keeps growing. */
export interface RulesetBody {
  name: string;
  pieces: PieceDefinition[];
  start?: PositionDefinition | null;
  start_n?: number | null;
  start_m?: number | null;
}

export const listRulesets = () => get<RulesetSummary[]>("/rulesets");

export const getRuleset = (id: string) =>
  get<RulesetDetail>(`/rulesets/${id}`);

export const getStandardPieces = () =>
  get<{ pieces: PieceDefinition[] }>("/rulesets/standard");

export const createRuleset = (body: RulesetBody) =>
  post<RulesetDetail>("/rulesets", body);

export const updateRuleset = (id: string, body: RulesetBody) =>
  put<RulesetDetail>(`/rulesets/${id}`, body);

export const deleteRuleset = (id: string) =>
  del<{ ok: boolean }>(`/rulesets/${id}`);

// ===========================================================================
//  Matchmaking — open game proposals
// ===========================================================================

export interface MatchRequestOut {
  id: string;
  creator_id: string;
  creator_name: string;
  creator_plays: "white" | "black";
  topology: string;
  n: number;
  m: number | null;
  ruleset_id: string | null;
  ruleset_name: string | null;
  created_at: string;
  /** True if the viewer created this request — show Cancel not Join. */
  yours: boolean;
}

export interface CreateMatchRequest {
  topology?: "flat" | "cylinder" | "torus";
  n?: number;
  m?: number;
  creator_plays?: "white" | "black";
  ruleset_id?: string;
}

export const listMatchRequests = () =>
  get<MatchRequestOut[]>("/matchmaking");

export const createMatchRequest = (opts: CreateMatchRequest = {}) =>
  post<MatchRequestOut>("/matchmaking", opts);

export const acceptMatchRequest = (id: string) =>
  post<{ game_id: string; your_seat: "white" | "black" }>(
    `/matchmaking/${id}/accept`, {},
  );

export const cancelMatchRequest = (id: string) =>
  del<{ ok: boolean }>(`/matchmaking/${id}`);

/** WS event shapes — see backend ws.py / matchmaking.py broadcasts. */
export type LobbyEvent =
  | { type: "match.created"; request: MatchRequestOut }
  | { type: "match.removed"; request_id: string }
  | {
      type: "match.accepted";
      request_id: string;
      game_id: string;
      white_user_id: string;
      black_user_id: string;
    };

// ===========================================================================
//  Offline fallback — bindLocalContext re-export
//
//  The old mockApi exported this for the store to bind its local
//  engine.  We keep a stub so the import doesn't break, but it's a
//  no-op — the real client doesn't need local context because the
//  server is authoritative.
// ===========================================================================

export function bindLocalContext(_ctx: unknown): void {
  /* no-op — kept for import compatibility with gameStore.ts */
}
