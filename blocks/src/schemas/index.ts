/**
 * TypeScript source of truth for the variant format.
 *
 * A `GameRecord` is the complete, self-contained, round-trippable
 * description of a game: board geometry, piece catalogue, seating plan,
 * placement rules, scoring constants, and the move history.  Export one
 * of these to JSON and you can replay the game byte-for-byte in any
 * client that speaks this schema.
 *
 * Keep the `.schema.json` siblings in sync — they exist for external
 * tooling (ajv in CI, IDE completion on hand-authored preset files).
 * Inside the app, THESE types are what the compiler checks.
 */

// ---------------------------------------------------------------------------
//  Primitives
// ---------------------------------------------------------------------------

/** (col, row).  Col increases rightward, row increases downward.
 *  Screen-natural — no rank-flip needed, unlike chess. */
export type IntVec2 = readonly [number, number];

// ---------------------------------------------------------------------------
//  Piece schema — a polyomino shape
// ---------------------------------------------------------------------------

/**
 * One polyomino in its canonical orientation.
 *
 * `cells` are offsets from an anchor; (0,0) MUST be one of them.  The
 * canonical orientation is arbitrary (whatever the author drew) — the
 * engine's `compileShapes()` derives all 1..8 unique rotations and
 * reflections at load time, so the JSON stays minimal.
 *
 * No symmetry hint in the schema.  Symmetry is derivable from the cell
 * list (the X-pentomino has 1 orientation, the F-pentomino has 8) and
 * carrying a denormalised field here just invites drift.
 */
export interface PieceShape {
  /** Short stable id — "I1" monomino, "L4" L-tetromino, "F5" F-pentomino.
   *  Convention is `{letter}{cellCount}` but the engine doesn't parse
   *  it; any unique string works for custom pieces. */
  id: string;
  /** Human label for the tray tooltip. */
  name: string;
  /** Cell offsets.  Must include (0,0).  Must be 4-connected (every
   *  cell reachable from every other cell via orthogonal steps) —
   *  `compileShapes()` validates this and throws. */
  cells: IntVec2[];
}

// ---------------------------------------------------------------------------
//  Board schema
// ---------------------------------------------------------------------------

/**
 * Where a colour's first piece must go.
 *
 * `mode: "cover"` — the first piece's footprint must include `cell`.
 *   This is standard Blokus: your first piece covers your corner.
 *
 * Reserved for future: `mode: "touch-corner"` — first piece need only
 *   be diagonally adjacent to `cell`.  Some house rules use this.
 */
export interface Anchor {
  colorIndex: number;
  cell: IntVec2;
  mode: "cover";
}

/**
 * Flat rectangular grid.  No topology field — Blokus doesn't wrap.
 *
 * `blockedCells` is reserved for a later version (irregular boards,
 * holes in the middle).  For now every cell within [0,w)×[0,h) is
 * playable.
 */
export interface BoardDefinition {
  name: string;
  width: number;
  height: number;
  /** One anchor per colour that appears in `seating.turnOrder`.
   *  Colours without an anchor can't make a first move — the
   *  validator catches that. */
  anchors: Anchor[];
}

// ---------------------------------------------------------------------------
//  Seating schema — who plays which colour, when
// ---------------------------------------------------------------------------

/** Display metadata for one colour.  The engine only sees `index`;
 *  name and hex are pure presentation. */
export interface ColorDef {
  index: number;
  name: string;
  /** CSS colour string. */
  hex: string;
}

/**
 * The player↔colour↔turn mapping.
 *
 * `turnOrder` is the colour cycle — which colour plays 1st, 2nd, 3rd, …
 * wrapping forever.  Classic Blokus is [0,1,2,3] = Blue, Yellow, Red,
 * Green.
 *
 * `colorRotation` is the seat cycle — which PLAYER drives a given
 * colour on that colour's 1st, 2nd, 3rd, … occurrence.  The list
 * cycles.  A length-1 list is a fixed assignment (the common case);
 * a length-N list means the colour rotates through N players.
 *
 *   Classic 4-player:
 *     colorRotation = [[0], [1], [2], [3]]
 *     → Blue is always P0, Yellow always P1, etc.
 *
 *   Classic 2-player, each owns two colours:
 *     colorRotation = [[0], [1], [0], [1]]
 *     → P0 always plays Blue and Red; P1 always plays Yellow and Green.
 *
 *   2-player alternating pairs:
 *     colorRotation = [[0], [1], [0,1], [1,0]]
 *     → Blue fixed P0, Yellow fixed P1.  Red goes P0, P1, P0, P1, …
 *       Green goes P1, P0, P1, P0, …  So every other full cycle the
 *       "extra" two colours swap hands.
 *
 * Resolving "who plays now" is deterministic from game history:
 * `GameState.playCounts` tracks how many times each colour has placed,
 * and `currentPlayer()` in engine/state.ts indexes into colorRotation
 * with that count modulo the rotation length.
 *
 * Indexed by colour index — colorRotation[c] is the rotation for
 * colour c.  Must have an entry for every colour in `turnOrder`.
 */
export interface SeatDefinition {
  colors: ColorDef[];
  turnOrder: number[];
  playerCount: number;
  colorRotation: number[][];
}

// ---------------------------------------------------------------------------
//  Placement rules — the composable atom
// ---------------------------------------------------------------------------

/** How two cells touch.
 *  "edge"   — orthogonally adjacent (share a side).
 *  "corner" — diagonally adjacent (share exactly one vertex).
 *
 * A cell that shares a side with another also shares two corners with
 * it, but for rule purposes we classify by the STRONGEST contact:
 * if two cells are edge-adjacent, that's an edge contact, not a corner
 * contact.  This matches player intuition — "no edge touching" means
 * no edge touching, even though edges imply corners geometrically. */
export type ContactKind = "edge" | "corner";

/**
 * One placement constraint.  The ruleset is a list of these; a
 * placement is legal iff EVERY rule passes.
 *
 * `scope` — which neighbours this rule cares about.  Same-colour
 *   neighbours are cells already placed by the same colour; other-colour
 *   neighbours are everything else on the board.
 *
 * `required` — at least one cell in the new piece's footprint must
 *   have a neighbour of this kind in this scope.  Fails if the piece
 *   is "floating" with no qualifying contact at all.
 *
 * `forbidden` — NO cell in the footprint may have a neighbour of this
 *   kind in this scope.  Fails the instant one is found.
 *
 * Standard Blokus is one rule:
 *   { scope: "same-color", required: "corner", forbidden: "edge" }
 * — you must touch your own colour diagonally, and must not touch it
 * orthogonally.  No constraint on other colours at all.
 *
 * The first-move anchor check is NOT expressed as an AdjacencyRule.
 * It's a special case that runs before any adjacency rule and
 * short-circuits them all — your first piece has nothing to touch
 * yet, so "required: corner" would otherwise trivially fail.
 */
export interface AdjacencyRule {
  scope: "same-color" | "other-color";
  required?: ContactKind;
  forbidden?: ContactKind;
}

// ---------------------------------------------------------------------------
//  Scoring schema
// ---------------------------------------------------------------------------

/**
 * Scoring constants.  These live in the record rather than being
 * engine constants so Junior (no bonuses) and house-rule variants can
 * zero them out without a code change.
 *
 * Base score is always −(cells remaining in hand); these constants are
 * the additive bonuses on top.
 */
export interface ScoringConfig {
  /** Bonus for emptying your hand entirely.  Classic: 15. */
  allPlacedBonus: number;
  /** Extra bonus if the monomino was your LAST piece placed.
   *  Classic: 5.  Only applies if `allPlacedBonus` also applies
   *  (you can't get the monomino bonus with pieces still in hand). */
  monominoLastBonus: number;
  /** Which piece id counts as "the monomino" for the above.
   *  Classic: "I1".  If the variant has no such piece this bonus
   *  is unreachable — that's fine, set monominoLastBonus to 0. */
  monominoId: string;
}

// ---------------------------------------------------------------------------
//  Game record — the export format
// ---------------------------------------------------------------------------

/**
 * Self-contained, replayable game record.  Bundles everything: config
 * plus history.  `loadGameRecord()` replays `moves` against a fresh
 * state built from the other fields and lands on the current position.
 */
export interface GameRecord {
  /** Schema version.  Bump when a breaking change lands so old exports
   *  can be migrated instead of silently misread. */
  version: 1;
  meta?: {
    title?: string;
    createdAt?: string;
  };
  board: BoardDefinition;
  pieces: PieceShape[];
  seating: SeatDefinition;
  rules: AdjacencyRule[];
  scoring: ScoringConfig;
  /** Notation strings — see engine/notation.ts.
   *  "0:F5@7,12:3" is colour 0 placing the F-pentomino at col 7
   *  row 12 in orientation 3.  "1:pass" is colour 1 passing. */
  moves: string[];
  result?: "in-progress" | "finished";
}
