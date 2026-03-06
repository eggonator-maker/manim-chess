/**
 * Custom starting-position presets, persisted to localStorage.
 *
 * A saved preset is a full `GameRecord`, not a bare `PositionDefinition`.
 * Positions don't exist in a vacuum — a king on h8 of a flat 8×8 is at a
 * corner, on an 8×8 torus it has four neighbours.  The board def (topology,
 * dimensions, slider caps) has to travel with it.  Conveniently this means
 * "load a custom preset" is literally the existing `loadGameRecord` path;
 * no new deserialisation surface.
 *
 * We DON'T use zustand's `persist` middleware.  That would persist the
 * entire store (gameState, moveLog, …), which sounds nice until you
 * realise a mid-game position in localStorage survives a hot-reload that
 * changed the rule engine.  Scoping persistence to this one array is
 * deliberate — if the record schema ever changes, a stale preset fails
 * `loadGameRecord` at load time (one bad entry), not at app boot (brick).
 */

import type { GameRecord } from "../schemas";

export interface CustomPreset {
  id: string;
  name: string;
  /** Who built it — one of the seat names at save time.  Empty string
   *  if nobody was seated or the preset predates this field. */
  author: string;
  createdAt: string; // ISO timestamp
  record: GameRecord;
}

const STORAGE_KEY = "geometry-chess:custom-presets";

/**
 * Read all presets.  Returns [] on any failure (bad JSON, wrong shape,
 * localStorage not available in the current context).  We do NOT try to
 * salvage a partially-bad array — a user who hand-edits localStorage
 * gets what they deserve, and a schema migration path would add more
 * code than the feature is worth.
 */
export function readCustomPresets(): CustomPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Shallow sniff — we trust the rest because we're the only writer.
    // A deeper validation would duplicate loadGameRecord's job.
    // `author` defaulted in a second pass: presets saved before the
    // field existed don't have it, and we want them to pass the
    // filter rather than silently vanish from the user's library.
    return parsed
      .filter(
        (p): p is CustomPreset =>
          p != null &&
          typeof p === "object" &&
          typeof (p as CustomPreset).id === "string" &&
          typeof (p as CustomPreset).name === "string" &&
          (p as CustomPreset).record != null,
      )
      .map((p) => ({ ...p, author: typeof p.author === "string" ? p.author : "" }));
  } catch {
    return [];
  }
}

/**
 * Write all presets.  Silently swallows quota-exceeded / private-mode
 * errors — the in-memory copy in the store is still authoritative for
 * this session.  Next session will start fresh, which is a graceful
 * degradation; the alternative is a toast the user can't fix.
 */
export function writeCustomPresets(presets: CustomPreset[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // QuotaExceededError, SecurityError (Safari private mode), or
    // localStorage polyfill throwing in an SSR dry-run.  None fatal.
  }
}

/** Non-crypto ID.  We only need uniqueness within one user's
 *  localStorage on one origin.  `crypto.randomUUID()` would be
 *  stronger but isn't available in every context the store might
 *  initialise in (test runners, older mobile webviews). */
export function newPresetId(): string {
  return `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
