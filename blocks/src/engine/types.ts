/**
 * Engine-wide shared types.
 *
 * NOTHING in engine/** may import from react, react-dom, zustand, or
 * the DOM.  This directory compiles standalone and is the portable
 * core for web / React Native / headless test runners.
 *
 * The engine knows about colours only as indices.  Names, hex codes,
 * and which human sits where all live in the schema and the store —
 * the engine just shuffles numbers.
 */

// ---------------------------------------------------------------------------
//  Cells
// ---------------------------------------------------------------------------

/** (col, row), 0-indexed.  Col increases rightward, row increases
 *  downward — screen-natural.  No rank-flip needed. */
export type Cell = readonly [col: number, row: number];

/** String key for a cell — JS Maps don't do tuple value-equality.
 *  Convention: "col,row". */
export type CellKey = string;
export const cellKey = (c: Cell): CellKey => `${c[0]},${c[1]}`;
export const cellEq = (a: Cell, b: Cell): boolean =>
  a[0] === b[0] && a[1] === b[1];

/** Translate a relative offset list by an anchor.  Used everywhere
 *  a piece orientation gets placed on the board. */
export const translate = (cells: readonly Cell[], by: Cell): Cell[] =>
  cells.map((c) => [c[0] + by[0], c[1] + by[1]] as const);

// ---------------------------------------------------------------------------
//  Colours & pieces
// ---------------------------------------------------------------------------

/** 0-indexed.  Classic is 0=Blue 1=Yellow 2=Red 3=Green but the
 *  engine doesn't care — the mapping lives in `SeatDefinition`. */
export type ColorIndex = number;

/** String id of a piece shape — "I1", "F5", etc.  Not parsed. */
export type PieceId = string;

/**
 * A piece shape with all its distinct orientations precomputed.
 *
 * `orientations[i]` is a list of cell offsets, normalized so the
 * bounding box's top-left is at (0,0).  orientations[0] is the
 * canonical one (same as the schema `cells`, normalized).
 *
 * This is the runtime-compiled form of `schemas.PieceShape` —
 * built once by `compileShapes()` in serialization.ts, never
 * serialized back out (the JSON schema carries only the canonical
 * `cells`).
 */
export interface CompiledShape {
  readonly id: PieceId;
  readonly name: string;
  /** cells.length — the score cost of leaving this piece unplayed. */
  readonly size: number;
  /** 1..8 distinct orientations, each normalized to min-corner (0,0). */
  readonly orientations: ReadonlyArray<ReadonlyArray<Cell>>;
  /** For `flip()`: flipIndex[i] is the orientation index that's the
   *  mirror of orientation i.  Self-inverse: flipIndex[flipIndex[i]]=i.
   *  If a piece has no chirality (e.g. the X-pentomino) every entry
   *  is the identity. */
  readonly flipIndex: ReadonlyArray<number>;
}

// ---------------------------------------------------------------------------
//  Placements — the Blokus analogue of chess moves
// ---------------------------------------------------------------------------

/**
 * A proposed placement.  `footprint` is precomputed (orientation cells
 * translated by anchor) so the UI can highlight without re-doing the
 * math, and so legality checks don't allocate per call.
 *
 * `anchor` is where orientation[0]'s (0,0) cell lands.  Because
 * orientations are normalized to min-corner=(0,0), the anchor is also
 * the top-left of the footprint's bounding box.  Picking this
 * convention (vs. "anchor is the centroid" or "anchor is wherever
 * cell[0] is") makes hover UX predictable: the ghost always extends
 * rightward and downward from the cursor.
 */
export interface CandidatePlacement {
  readonly colorIndex: ColorIndex;
  readonly pieceId: PieceId;
  readonly orientation: number;
  readonly anchor: Cell;
  readonly footprint: ReadonlyArray<Cell>;
}

/**
 * A placement that has been committed.  Carries everything needed to
 * reverse it (undoPlacement).
 *
 * We don't store the full pre-state like chess `PlayedMove.moved` does
 * because Blokus placements are simpler: there's no "piece state"
 * (facing, hasMoved) to snapshot.  Undo is just: remove the footprint
 * cells, put the piece back in hand, decrement the play count,
 * unrecord lastPlaced.  `wasFirstMove` lets undo restore lastPlaced to
 * absent rather than to some stale prior value (there was no prior
 * value on a first move).
 */
export interface PlayedPlacement extends CandidatePlacement {
  readonly notation: string;
  /** Was this colour's playCount == 0 before this placement?
   *  Undo uses this to know whether to clear `lastPlaced[color]`
   *  entirely vs. restore it to the *previous* piece — but we can't
   *  know the previous piece without the full log, so the store's
   *  undo walks the moveLog instead.  This flag is kept for the
   *  notation round-trip and future server sync, where the full
   *  log may not be on hand. */
  readonly wasFirstMove: boolean;
}

/**
 * A pass — a colour that could not (or chose not to) place anything.
 * Carried in the move log alongside PlayedPlacement so replay sees
 * the full turn sequence.
 */
export interface PlayedPass {
  readonly colorIndex: ColorIndex;
  readonly notation: string;
}

/** Discriminated union for the move log. */
export type PlayedTurn =
  | ({ readonly kind: "place" } & PlayedPlacement)
  | ({ readonly kind: "pass" } & PlayedPass);
