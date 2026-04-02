/**
 * Polyomino geometry.  The "interesting maths" file.
 *
 * A polyomino has up to 8 orientations: 4 rotations × 2 reflections.
 * Most have fewer because of symmetry — the X-pentomino has 1 (it's
 * identical under every transform), the I-tromino has 2, the
 * F-pentomino has the full 8.
 *
 * All functions here are pure and operate on cell-offset lists.
 * `normalize()` is the key: it translates a cell list so its bounding
 * box's top-left sits at (0,0) and sorts the cells into a canonical
 * order.  Two orientations are "the same" iff their normalized forms
 * are identical, so dedup is a simple string-key Set.
 */

import type { Cell } from "./types";

// ---------------------------------------------------------------------------
//  Transforms — all return NEW arrays
// ---------------------------------------------------------------------------

/** 90° clockwise.  (x, y) → (y, -x) in standard math coordinates,
 *  but our y axis points DOWN (screen coords), so a clockwise quarter
 *  turn as seen on screen is (x, y) → (-y, x).  Normalize after to
 *  pull the bounding box back to the origin — otherwise every
 *  rotation accumulates a drift. */
export function rotate90(cells: readonly Cell[]): Cell[] {
  return cells.map(([x, y]) => [-y, x] as const);
}

/** Mirror across the vertical axis.  Chirality flip — this is what
 *  turns an S-tetromino into a Z-tetromino. */
export function reflect(cells: readonly Cell[]): Cell[] {
  return cells.map(([x, y]) => [-x, y] as const);
}

/**
 * Translate so min(x) = min(y) = 0, then sort lexicographically.
 *
 * The sort makes normalized forms comparable by string-join: two
 * cell lists representing the same shape in the same orientation
 * will have identical `JSON.stringify(normalize(cells))`.  Without
 * the sort, `[[0,0],[1,0]]` and `[[1,0],[0,0]]` would be "different".
 */
export function normalize(cells: readonly Cell[]): Cell[] {
  let minX = Infinity;
  let minY = Infinity;
  for (const [x, y] of cells) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  }
  const shifted = cells.map(([x, y]) => [x - minX, y - minY] as const);
  // Lexicographic: x-major, y-minor.  Stable across runs.
  return shifted.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Stable string key for a normalized orientation — the dedup handle. */
const orientKey = (cells: readonly Cell[]): string =>
  cells.map(([x, y]) => `${x},${y}`).join("|");

// ---------------------------------------------------------------------------
//  Orientation enumeration
// ---------------------------------------------------------------------------

/**
 * All distinct orientations of a polyomino, plus a lookup table for
 * jumping from any orientation to its mirror.
 *
 * Orientations are generated in a fixed order: the four rotations of
 * the input, then the four rotations of its mirror.  Dedup happens
 * by normalized key — the FIRST occurrence wins, so the canonical
 * orientation (rotation 0, no flip) is always orientations[0].
 *
 * `flipIndex[i]` is the index in `orientations` of the mirror of
 * `orientations[i]`.  For achiral pieces (palindromic under reflect,
 * like the X-pentomino or any I-piece) every flipIndex entry equals
 * its own index — "flip" is a no-op.  For chiral pieces (S4, Z5, F5)
 * flipIndex pairs up two distinct indices.
 *
 * Why carry `flipIndex` instead of just re-applying reflect()?  Because
 * the UI holds an orientation INDEX, not a cell list.  When the user
 * presses F we need "which index is the mirror of my current index",
 * which requires this precomputed map — recomputing would mean
 * reflect → normalize → linear search through orientations[], on
 * every keypress.  This table makes it O(1).
 */
export function uniqueOrientations(base: readonly Cell[]): {
  orientations: Cell[][];
  flipIndex: number[];
} {
  // Generate all 8 candidates in a deterministic order.
  // candidates[0..3] = rotations of base, candidates[4..7] = rotations
  // of reflect(base).  candidates[k+4] is the mirror of candidates[k].
  const candidates: Cell[][] = [];
  let cur: Cell[] = normalize(base);
  for (let i = 0; i < 4; i++) {
    candidates.push(cur);
    cur = normalize(rotate90(cur));
  }
  cur = normalize(reflect(base));
  for (let i = 0; i < 4; i++) {
    candidates.push(cur);
    cur = normalize(rotate90(cur));
  }

  // Dedup, keeping first occurrence.  keyToIndex maps the normalized
  // key to its position in the OUTPUT (deduped) list, not the
  // candidates list — we need the output position for flipIndex.
  const orientations: Cell[][] = [];
  const keyToIndex = new Map<string, number>();
  const candidateToOutput: number[] = []; // candidates[k] → orientations index

  for (const cand of candidates) {
    const key = orientKey(cand);
    const existing = keyToIndex.get(key);
    if (existing !== undefined) {
      candidateToOutput.push(existing);
    } else {
      const idx = orientations.length;
      orientations.push(cand);
      keyToIndex.set(key, idx);
      candidateToOutput.push(idx);
    }
  }

  // flipIndex: for each output orientation, find which candidate
  // produced it, then look up that candidate's mirror (k ↔ k±4)
  // and see where THAT landed in the output.
  //
  // We walk the candidates rather than the output because the mirror
  // relation is defined on the 8-element candidate space.  Multiple
  // candidates can map to one output orientation (that's the whole
  // point of dedup), so the first candidate for each output index is
  // the one we use — but since mirrors come in pairs, any choice is
  // consistent.
  const flipIndex: number[] = new Array(orientations.length).fill(-1);
  for (let k = 0; k < 8; k++) {
    const out = candidateToOutput[k]!;
    if (flipIndex[out] === -1) {
      const mirrorK = k < 4 ? k + 4 : k - 4;
      flipIndex[out] = candidateToOutput[mirrorK]!;
    }
  }

  return { orientations, flipIndex };
}

// ---------------------------------------------------------------------------
//  Connectivity check — validator for custom pieces
// ---------------------------------------------------------------------------

/**
 * Is every cell reachable from every other via orthogonal steps?
 * Polyominoes are 4-connected by definition; a disconnected cell list
 * is two polyominoes, not one, and would behave weirdly in play
 * (you'd place two separate blobs with one click).
 *
 * Flood-fill from cell[0].  O(n) with a Set for visited.
 */
export function isConnected(cells: readonly Cell[]): boolean {
  if (cells.length === 0) return false;
  const cellSet = new Set(cells.map(([x, y]) => `${x},${y}`));
  const visited = new Set<string>();
  const queue: Cell[] = [cells[0]!];
  visited.add(`${cells[0]![0]},${cells[0]![1]}`);

  while (queue.length > 0) {
    const [x, y] = queue.pop()!;
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]] as const) {
      const key = `${x + dx},${y + dy}`;
      if (cellSet.has(key) && !visited.has(key)) {
        visited.add(key);
        queue.push([x + dx, y + dy]);
      }
    }
  }

  return visited.size === cells.length;
}
