/**
 * Engine-wide shared types.
 *
 * NOTHING in engine/** may import from react, three, @react-three/*,
 * zustand, or the DOM.  This directory compiles standalone and is
 * the portable core for web / React Native / headless test runners.
 */

/** (file, rank), 0-indexed.  file increases left→right (a, b, c, …);
 *  rank increases toward the opponent (white's back rank is rank 0). */
export type Square = readonly [file: number, rank: number];

/** Flat 3-vector.  We use number tuples, not THREE.Vector3, so the
 *  engine has zero three.js dependency.  View layer converts at the
 *  boundary. */
export type Vec3 = readonly [x: number, y: number, z: number];

/** String key for a square — for use as Map/Record keys (tuples aren't
 *  identity-equal in JS).  Convention: "f,r". */
export type SquareKey = string;
export const sqKey = (sq: Square): SquareKey => `${sq[0]},${sq[1]}`;
export const sqEq = (a: Square, b: Square): boolean =>
  a[0] === b[0] && a[1] === b[1];

// ---------------------------------------------------------------------------
//  Pieces
// ---------------------------------------------------------------------------

export enum Color {
  WHITE = 0,
  BLACK = 1,
}

export const otherColor = (c: Color): Color =>
  c === Color.WHITE ? Color.BLACK : Color.WHITE;

/**
 * Piece type identifier.  Single letter for the standard six;
 * multi-char for customs (e.g. "NR" nightrider).  Matches
 * `PieceDefinition.id` in the schema.
 *
 * We keep this as a string (not an enum) so custom piece types loaded
 * from JSON don't need a code change.  The MVP rule engine does switch
 * on the six known ids — unknown ids get an empty move list.
 */
export type PieceTypeId = string;

/** Standard six — ids match PGN piece letters. */
export const STD_PIECES = {
  PAWN: "P",
  KNIGHT: "N",
  BISHOP: "B",
  ROOK: "R",
  QUEEN: "Q",
  KING: "K",
} as const;

/**
 * A piece on the board.
 *
 * `facing` is only meaningful for pieces whose definition has
 * `orientation: "forward"` (pawns).  For colour-symmetric pieces it's
 * ignored by the rule engine but carried through for round-trip
 * serialization.
 *
 * `hasMoved` gates movement atoms with `if: { type: "initialPosition" }`.
 */
export interface Piece {
  readonly color: Color;
  readonly typeId: PieceTypeId;
  /** (df, dr) unit-ish vector.  (0,1) = "face +rank". */
  readonly facing: readonly [number, number];
  readonly hasMoved: boolean;
}

// ---------------------------------------------------------------------------
//  Moves
// ---------------------------------------------------------------------------

/**
 * A generated move candidate.  `capture` is the piece that *would* be
 * removed (or null for quiet moves) — it's stored here so highlight UI
 * can distinguish quiet-dots from capture-rings without re-probing the
 * board.
 */
export interface CandidateMove {
  readonly origin: Square;
  readonly destination: Square;
  readonly piece: Piece;
  readonly capture: Piece | null;
  readonly promotion: PieceTypeId | null;
}

/**
 * A move that has been played.  Mirrors manim's `_UndoRecord` — carries
 * everything needed to reverse one ply.
 */
export interface PlayedMove {
  readonly origin: Square;
  readonly destination: Square;
  /** The piece as it was *before* the move (pre-promotion, pre-hasMoved). */
  readonly moved: Piece;
  readonly captured: Piece | null;
  readonly promotedFrom: PieceTypeId | null;
  /** UCI text, for the move log.  e.g. "e2e4", "e7e8q". */
  readonly uci: string;
}
