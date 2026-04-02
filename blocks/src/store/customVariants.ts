/**
 * localStorage-backed custom variant persistence.  Same pattern as
 * chess's customPresets.ts — read on boot, write on every mutation,
 * graceful degradation if storage is unavailable.
 *
 * A CustomVariant is a saved GameRecord with metadata.  The whole
 * record is bundled — board, pieces, seating, rules, scoring — so
 * loading is a single `loadGameRecord(variant.record)` call with no
 * cross-referencing.  Moves array is always empty (you save variants,
 * not games-in-progress — game saves are a separate feature).
 */

import type { GameRecord } from "../schemas";

const STORAGE_KEY = "blocks:custom-variants";

export interface CustomVariant {
  id: string;
  name: string;
  createdAt: string;
  record: GameRecord;
}

export function newVariantId(): string {
  return `cv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function readCustomVariants(): CustomVariant[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return [];
    const parsed = JSON.parse(raw);
    // Basic shape check — if someone's been poking at localStorage
    // manually we'd rather drop the bad entry than crash the app.
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is CustomVariant =>
        v !== null &&
        typeof v === "object" &&
        typeof v.id === "string" &&
        typeof v.record === "object",
    );
  } catch {
    // Private browsing / quota / storage disabled — treat as empty.
    return [];
  }
}

export function writeCustomVariants(variants: readonly CustomVariant[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(variants));
  } catch {
    // Quota exceeded or storage unavailable.  Silently drop — the
    // in-memory list is still current for this session, and the user
    // will discover on reload that nothing saved.  A toast would be
    // nicer but that's a UI concern; this file stays dumb.
  }
}
