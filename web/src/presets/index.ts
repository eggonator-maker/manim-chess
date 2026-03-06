/**
 * Shipped presets.
 *
 * Each preset is a **factory** `(nf, nr) => GameRecord`, not a static
 * record — board dimensions are runtime knobs in the UI.  Everything
 * downstream (topology radii, army placement, slider-range caps)
 * derives from nf/nr, so spinning either dial rebuilds a coherent
 * game rather than an 8×8 army adrift on a 12×6 cylinder.
 *
 * Every factory defaults `nr = nf` so callers that only care about
 * square boards (smoke tests, one-liner demos) can pass a single arg.
 *
 * The torus preset uses the *offset* starting position from
 * scenes.py:_torus_start — armies pulled one rank inward so there's a
 * buffer across the wrap seam.  With the standard edge-to-edge
 * arrangement, the back ranks are adjacent through the seam and the
 * game is a ply-0 checkmate under strict legality.
 */

import type { GameRecord, PieceDefinition, Placement } from "../schemas";
import { standardStartPosition } from "../engine/state";
import standardPiecesJson from "./standard-pieces.json";

// JSON imports widen tuple literals to `number[]` and string-literal
// unions to `string`, so a direct cast doesn't satisfy the schema's
// `readonly [number, number]` / `"slide"|"leap"` etc.  For this
// hand-authored preset the JSON Schema file is the real contract — the
// TS cast is a rubber stamp.  Untrusted JSON (user import) goes through
// loadGameRecord at runtime, not through a compile-time import.
export const STANDARD_PIECES =
  standardPiecesJson as unknown as PieceDefinition[];

// ---------------------------------------------------------------------------
//  Preset factory type + size bounds
// ---------------------------------------------------------------------------

export type PresetFactory = (nf: number, nr?: number) => GameRecord;

/** UI-enforced bounds on each axis independently.
 *  Lower (rank axis): below 4, standardStartPosition's two armies
 *         overlap (white on 0,1; black on nr-1,nr-2 — at nr=3 that's
 *         ranks 2,1 = shared row).  The file axis has no hard lower
 *         bound beyond the topology's ≥2, but a board narrower than 4
 *         files has no queen and plays more like a puzzle, so we
 *         apply the same floor for simplicity.
 *  Upper: above 16 the knight-padding gets absurd (back rank becomes
 *         R N B Q K B N R N N N N N N N N) and nf×nr tile meshes
 *         start to matter on integrated GPUs.  Not a hard engine
 *         limit — pick a bigger number here if you want a 20×24
 *         torus, everything downstream copes. */
export const MIN_BOARD_SIZE = 4;
export const MAX_BOARD_SIZE = 16;
export const DEFAULT_BOARD_SIZE = 8;

// ---------------------------------------------------------------------------
//  Flat nf×nr — the baseline
// ---------------------------------------------------------------------------

export const FLAT: PresetFactory = (nf, nr = nf) => ({
  version: 1,
  meta: { title: `Flat ${nf}×${nr} — standard chess` },
  board: { name: `Flat ${nf}×${nr}`, topology: "flat", n: nf, m: nr },
  pieces: STANDARD_PIECES,
  start: standardStartPosition(nf, nr),
  moves: [],
  result: "in-progress",
});

// ---------------------------------------------------------------------------
//  Cylinder nf×nr — files wrap
// ---------------------------------------------------------------------------

export const CYLINDER: PresetFactory = (nf, nr = nf) => {
  // Cap slider range so a rook on an empty rank can't sweep the
  // entire circumference.  The circumference is the FILE axis — a
  // 16×6 cylinder should cap like a 16×16, not a 6×6.  Scales as
  // nf/2; at nf=8 → 4 (the historical square-board value).
  const cap = Math.floor(nf / 2);
  return {
    version: 1,
    meta: { title: `Cylinder ${nf}×${nr} — files wrap` },
    board: {
      name: `Cylinder ${nf}×${nr}`,
      topology: "cylinder",
      n: nf,
      m: nr,
      sliderRangeOverrides: { R: cap, Q: cap, B: cap },
    },
    pieces: STANDARD_PIECES,
    start: standardStartPosition(nf, nr),
    moves: [],
    result: "in-progress",
  };
};

// ---------------------------------------------------------------------------
//  Torus nf×nr — both axes wrap, armies offset inward
// ---------------------------------------------------------------------------

/**
 * Port of scenes.py:_torus_start, generalised to arbitrary nf×nr.
 *
 * White back rank on row 1, pawns on row 2.
 * Black back rank on row nr-2, pawns on row nr-3.
 * That leaves one empty rank on each side of the wrap seam (rows 0
 * and nr-1) and nr-6 empty ranks between the pawn lines.
 *
 * The two axes do different jobs: nf controls how many pieces sit on
 * each back rank (knight-padded past 8), nr controls where the armies
 * sit vertically.  An 8×12 torus has the classic eight back-rank
 * pieces with four extra empty ranks between the pawns; a 12×8 torus
 * has twelve back-rank pieces with the classic two-rank gap.
 *
 * For nr < 6 the inter-army buffer goes negative — the offset
 * arrangement doesn't fit vertically.  Caller falls back to the
 * standard edge-to-edge start.  Degenerate game (back ranks adjacent
 * through the seam) but a legal position.
 */
function torusStart(nf: number, nr: number): Placement[] {
  let back: string[] = ["R", "N", "B", "Q", "K", "B", "N", "R"];
  if (nf < back.length) back = back.slice(0, nf);
  else while (back.length < nf) back.push("N");

  const out: Placement[] = [];
  for (let f = 0; f < nf; f++) {
    out.push({ square: [f, 1],      pieceTypeId: back[f]!, color: "white" });
    out.push({ square: [f, 2],      pieceTypeId: "P",      color: "white" });
    out.push({ square: [f, nr - 2], pieceTypeId: back[f]!, color: "black" });
    out.push({ square: [f, nr - 3], pieceTypeId: "P",      color: "black" });
  }
  return out;
}

export const TORUS: PresetFactory = (nf, nr = nf) => {
  // Tighter than the cylinder — both axes wrap.  We scale from the
  // SHORTER period: a rook on an 8×16 torus should not be allowed to
  // sweep 6 of 8 files just because the rank axis is long.  At
  // nf=nr=8 → 3 (the historical square-board value).
  const short = Math.min(nf, nr);
  const cap = Math.max(1, Math.floor((3 * short) / 8));
  return {
    version: 1,
    meta: { title: `Torus ${nf}×${nr} — both axes wrap, offset start` },
    board: {
      name: `Torus ${nf}×${nr}`,
      topology: "torus",
      n: nf,
      m: nr,
      sliderRangeOverrides: { R: cap, Q: cap, B: cap },
    },
    pieces: STANDARD_PIECES,
    // Fit-check gates on nr: the offset layout needs six ranks to
    // stack white-back/white-pawn/gap/black-pawn/black-back/gap.
    // Board width is irrelevant to whether it fits.
    start:
      nr >= 6
        ? { turn: "white", placements: torusStart(nf, nr) }
        : standardStartPosition(nf, nr),
    moves: [],
    result: "in-progress",
  };
};

// ---------------------------------------------------------------------------
//  Preset catalog for the dropdown
// ---------------------------------------------------------------------------

export interface PresetEntry {
  /** Stable label for the picker (no size baked in — the size lives
   *  in a separate control). */
  label: string;
  build: PresetFactory;
}

export const PRESETS: Record<string, PresetEntry> = {
  flat: { label: "Flat", build: FLAT },
  cylinder: { label: "Cylinder", build: CYLINDER },
  torus: { label: "Torus", build: TORUS },
};

export const DEFAULT_PRESET = "flat";
