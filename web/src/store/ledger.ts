/**
 * Player identity + completed-game ledger, persisted to localStorage.
 *
 * Same write-through pattern as customPresets.ts: the store keeps an
 * in-memory mirror and every mutation writes the whole array back out.
 * No incremental writes, no merging — last writer wins.  This is fine
 * because there IS only one writer (one tab, one store).  If two tabs
 * are open the one that writes last clobbers the other, which is the
 * same behaviour `customPresets` already has and nobody's complained.
 *
 * `PlayerSeats` is persisted separately from `LoggedGame[]` so the
 * seat names survive clearing the game log — you don't have to type
 * them back in just because you wiped your history.
 */

import type { GameOverReason } from "../engine/rules";

/** Who's sitting where.  Empty string = nobody named yet.  We don't
 *  use `null` because an `<input>` bound to null renders the literal
 *  string "null" in React's naïve case, and the distinction between
 *  "unset" and "empty" is one the user can't perceive from a text
 *  box anyway. */
export interface PlayerSeats {
  white: string;
  black: string;
}

export interface LoggedGame {
  id: string;
  /** ISO timestamp — when the mating move landed. */
  at: string;
  /** Snapshotted at game-over, NOT looked up from `PlayerSeats` at
   *  render time.  If you beat Bob then Bob leaves and Carol sits
   *  down, the logged win still says Bob. */
  white: string;
  black: string;
  result: GameOverReason;
  /** Who delivered the mate.  `null` when `result` is stalemate —
   *  there isn't a winner.  NOT `Color` because this is serialised
   *  and the enum is a number; "white"/"black" reads in the raw JSON
   *  without a decoder table. */
  winner: "white" | "black" | null;
  /** `record.board.name` — already baked as "Flat 8×8" etc. by the
   *  preset factory, so no re-derivation here. */
  board: string;
  plies: number;
}

const PLAYERS_KEY = "geometry-chess:players";
const GAME_LOG_KEY = "geometry-chess:game-log";

export function readPlayers(): PlayerSeats {
  try {
    const raw = localStorage.getItem(PLAYERS_KEY);
    if (!raw) return { white: "", black: "" };
    const p = JSON.parse(raw) as Partial<PlayerSeats>;
    // Coerce each seat independently — a half-bad record (one seat
    // fine, other seat garbage) salvages the good half.
    return {
      white: typeof p.white === "string" ? p.white : "",
      black: typeof p.black === "string" ? p.black : "",
    };
  } catch {
    return { white: "", black: "" };
  }
}

export function writePlayers(p: PlayerSeats): void {
  try {
    localStorage.setItem(PLAYERS_KEY, JSON.stringify(p));
  } catch {
    // Quota / private-mode / SSR.  In-memory copy in the store is
    // authoritative for this session; next session starts fresh.
  }
}

export function readGameLog(): LoggedGame[] {
  try {
    const raw = localStorage.getItem(GAME_LOG_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Shallow sniff on the two fields the renderer keys off.  A bad
    // entry is dropped rather than tanking the whole array — unlike
    // customPresets we DO try to salvage here, because a logged game
    // can't be re-made (the game's over).
    return parsed.filter(
      (g): g is LoggedGame =>
        g != null &&
        typeof g === "object" &&
        typeof (g as LoggedGame).id === "string" &&
        typeof (g as LoggedGame).result === "string",
    );
  } catch {
    return [];
  }
}

export function writeGameLog(log: LoggedGame[]): void {
  try {
    localStorage.setItem(GAME_LOG_KEY, JSON.stringify(log));
  } catch {
    // as above
  }
}

/** Same non-crypto ID scheme as presets — `crypto.randomUUID()` isn't
 *  available in every context the store initialises in (tsx test
 *  runner, older webviews). */
export function newGameLogId(): string {
  return `gl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
