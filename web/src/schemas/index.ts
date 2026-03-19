/**
 * TypeScript mirrors of the four JSON-Schema documents.
 *
 * These are the *source of truth* inside the app — the `.schema.json`
 * files exist for external tooling (IDE completion on preset files,
 * `ajv` validation in CI).  Keep the two in sync.
 *
 * See docs/SCHEMAS.md for full design rationale.
 */

// ---------------------------------------------------------------------------
//  Shared primitives
// ---------------------------------------------------------------------------

/** (df, dr) — file delta, rank delta. */
export type IntVec2 = readonly [number, number];

/** "white" | "black" as JSON-compatible strings.
 *  Engine-internal code uses `Color` enum from engine/types.ts;
 *  serialization layer converts at the boundary. */
export type ColorName = "white" | "black";

// ---------------------------------------------------------------------------
//  Piece schema
// ---------------------------------------------------------------------------

export type MovementKind = "slide" | "leap";
export type MovementCapability = "move" | "capture";

export type MovementCondition =
  | { type: "initialPosition" }
  | { type: "rank"; value: number }
  | { type: "custom"; id: string };

export interface MovementAtom {
  kind: MovementKind;
  vectors: IntVec2[];
  /** slide-only; null = topology default (n-1). */
  range?: number | null;
  can: MovementCapability[];
  if?: MovementCondition;
  requiresEmpty?: IntVec2[];
}

export type CaptureResolution =
  | { type: "replace" }
  | { type: "displace"; offset: IntVec2 }
  | { type: "ranged" };

export type Protection =
  | { type: "none" }
  | { type: "immune" }
  | { type: "royal" };

export interface PieceDefinition {
  id: string;
  name: string;
  glyphs: { white: string; black: string };
  orientation: "none" | "forward";
  isRoyal: boolean;
  /** Material value for evaluation / bot weighting.  Default
   *  heuristic on the server: 6 for custom pieces, standard table
   *  (P=1 N=B=3 R=5 Q=9) for the classical six. */
  value?: number;
  movement: MovementAtom[];
  captureResolution?: CaptureResolution;
  protection?: Protection;
  promotion?: {
    rank: "last" | number;
    options: string[];
  };
}

// ---------------------------------------------------------------------------
//  Board schema
// ---------------------------------------------------------------------------

export type TopologyId = "flat" | "cylinder" | "torus" | "mobius";

export interface BoardDefinition {
  name: string;
  topology: TopologyId;
  /** Board width (number of files, a..z). */
  n: number;
  /** Board height (number of ranks, 1..m).  Defaults to `n` (square
   *  board) if omitted — which is why it isn't `nr`: every pre-N×M
   *  exported game record has bare `{n: 8}` and no second dimension,
   *  and we want those to keep loading. */
  m?: number;
  topologyParams?: Record<string, number>;
  sliderRangeOverrides?: Record<string, number>;
  disabledPieces?: string[];
}

// ---------------------------------------------------------------------------
//  Position schema
// ---------------------------------------------------------------------------

export interface Placement {
  square: IntVec2;
  pieceTypeId: string;
  color: ColorName;
  /** Default: (0,1) for white, (0,-1) for black. */
  facing?: IntVec2;
  hasMoved?: boolean;
}

export interface PositionDefinition {
  turn: ColorName;
  placements: Placement[];
}

// ---------------------------------------------------------------------------
//  Game record schema — the export format
// ---------------------------------------------------------------------------

export interface GameRecord {
  version: 1;
  meta?: {
    title?: string;
    createdAt?: string;
    players?: { white?: string; black?: string };
  };
  board: BoardDefinition;
  pieces: PieceDefinition[];
  start: PositionDefinition;
  /** UCI long-algebraic: "e2e4", "e7e8q". */
  moves: string[];
  result?: "checkmate" | "stalemate" | "insufficient-material" | "in-progress";
}
