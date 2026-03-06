/**
 * UCI long-algebraic notation.  Port of the coordinate-notation half of
 * manim_chess/notation.py.
 *
 * Unlike SAN this format needs no position context: "e2e4" fully
 * specifies origin + destination, and an optional trailing promotion
 * letter ("e7e8q") covers the only other case.  That makes it ideal
 * for recording games — you can load a log into any topology/ruleset
 * without re-parsing against a running position.
 *
 * SAN parsing is deferred to v2 (needs a full RuleSet to disambiguate).
 */

import type { PieceTypeId, Square } from "./types";

const FILE_CHARS = "abcdefghijklmnopqrstuvwxyz";

/** (0, 0) → "a1", (7, 7) → "h8", (10, 3) → "k4". */
export function squareName(sq: Square): string {
  return `${FILE_CHARS[sq[0]]}${sq[1] + 1}`;
}

/** Inverse of squareName.  Each axis is range-checked against its own
 *  bound — on a rectangular board "a12" is legal iff nr≥12, regardless
 *  of how many files there are. */
export function parseSquare(name: string, nf: number, nr: number = nf): Square {
  const m = /^([a-z])(\d+)$/.exec(name.trim().toLowerCase());
  if (!m) throw new Error(`bad square: ${name}`);
  const f = FILE_CHARS.indexOf(m[1]!);
  const r = parseInt(m[2]!, 10) - 1;
  if (f < 0 || f >= nf || r < 0 || r >= nr) {
    throw new Error(`square ${name} out of range for ${nf}×${nr}`);
  }
  return [f, r];
}

/** (4,1) → (4,3) → "e2e4";  (4,6) → (4,7), "Q" → "e7e8q". */
export function moveToUci(
  origin: Square,
  destination: Square,
  promotion: PieceTypeId | null = null,
): string {
  let s = squareName(origin) + squareName(destination);
  if (promotion) s += promotion.toLowerCase();
  return s;
}

/** Inverse of moveToUci.  Returns [origin, destination, promotion|null]. */
export function parseUci(
  token: string,
  nf: number,
  nr: number = nf,
): [Square, Square, PieceTypeId | null] {
  const m = /^([a-z]\d+)([a-z]\d+)([a-z])?$/.exec(token.trim().toLowerCase());
  if (!m) throw new Error(`bad UCI token: ${token}`);
  const origin = parseSquare(m[1]!, nf, nr);
  const dest = parseSquare(m[2]!, nf, nr);
  const promo = m[3] ? m[3].toUpperCase() : null;
  return [origin, dest, promo];
}
