/**
 * Shipped variants.
 *
 * Each is a zero-arg factory `() => GameRecord`.  Blokus variants have
 * canonical sizes (Classic is ALWAYS 20×20, Duo is ALWAYS 14×14) —
 * board size is a variant attribute you change in the editor, not a
 * live knob on the play screen.  So no `(nf, nr) =>` signature the way
 * chess presets have; simpler UX: pick a variant, play it.
 *
 * Colour order follows the official rulebook: Blue, Yellow, Red, Green.
 * Index 0 is always Blue and always goes first.
 */

import type {
  AdjacencyRule,
  ColorDef,
  GameRecord,
  PieceShape,
  ScoringConfig,
} from "../schemas";
import standardPolyominoesJson from "./standard-polyominoes.json";

// JSON import widens tuple types to number[]; the hand-authored file
// is trusted (schema-validated in CI), so cast.  Untrusted JSON
// (user import) goes through loadGameRecord at runtime, not here.
export const STANDARD_PIECES =
  standardPolyominoesJson as unknown as PieceShape[];

// ---------------------------------------------------------------------------
//  Shared building blocks
// ---------------------------------------------------------------------------

/** The one standard rule.  Every shipped variant uses exactly this. */
const STANDARD_RULE: AdjacencyRule = {
  scope: "same-color",
  required: "corner",
  forbidden: "edge",
};

/** Standard scoring: +15 for emptying hand, +5 more for monomino-last. */
const STANDARD_SCORING: ScoringConfig = {
  allPlacedBonus: 15,
  monominoLastBonus: 5,
  monominoId: "I1",
};

/** The four classic colours.  Official hex values from the physical
 *  game's packaging — slightly muted so the board doesn't vibrate. */
const CLASSIC_COLORS: ColorDef[] = [
  { index: 0, name: "Blue",   hex: "#2e6bd6" },
  { index: 1, name: "Yellow", hex: "#e6c027" },
  { index: 2, name: "Red",    hex: "#d63030" },
  { index: 3, name: "Green",  hex: "#2f9e44" },
];

/** Four corners of a w×h board, in turn order. */
function cornerAnchors(w: number, h: number) {
  return [
    { colorIndex: 0, cell: [0,     0    ] as const, mode: "cover" as const },
    { colorIndex: 1, cell: [w - 1, 0    ] as const, mode: "cover" as const },
    { colorIndex: 2, cell: [w - 1, h - 1] as const, mode: "cover" as const },
    { colorIndex: 3, cell: [0,     h - 1] as const, mode: "cover" as const },
  ];
}

// ---------------------------------------------------------------------------
//  Variants
// ---------------------------------------------------------------------------

export type VariantFactory = () => GameRecord;

/**
 * Classic 4-player.  20×20, four colours, four humans each owning one.
 * This is "Blokus" with no qualifier.
 */
export const CLASSIC: VariantFactory = () => ({
  version: 1,
  meta: { title: "Classic" },
  board: {
    name: "Classic 20×20",
    width: 20,
    height: 20,
    anchors: cornerAnchors(20, 20),
  },
  pieces: STANDARD_PIECES,
  seating: {
    colors: CLASSIC_COLORS,
    turnOrder: [0, 1, 2, 3],
    playerCount: 4,
    colorRotation: [[0], [1], [2], [3]],
  },
  rules: [STANDARD_RULE],
  scoring: STANDARD_SCORING,
  moves: [],
  result: "in-progress",
});

/**
 * Classic board, 2 players each driving two FIXED colours.
 *
 * Turn sequence is still B→Y→R→G, so the mouse passes back and forth
 * every turn (P1-B, P2-Y, P1-R, P2-G, P1-B, …).  Each player's final
 * score is the sum of their two colours.  This is the standard
 * 2-player adaptation of the 4-player game.
 */
export const CLASSIC_2P: VariantFactory = () => ({
  ...CLASSIC(),
  meta: { title: "Classic — 2 players" },
  seating: {
    colors: CLASSIC_COLORS,
    turnOrder: [0, 1, 2, 3],
    playerCount: 2,
    // P1 owns Blue+Red, P2 owns Yellow+Green.  Each rotation list is
    // length-1 → fixed assignment, no rotation.
    colorRotation: [[0], [1], [0], [1]],
  },
});

/**
 * Classic board, 2 players, with the ROTATING-PAIR seat rule.
 *
 * Blue fixed to P1, Yellow fixed to P2 — but Red and Green swap hands
 * every cycle.  First cycle: P1-B, P2-Y, P1-R, P2-G.  Second cycle:
 * P1-B, P2-Y, P2-R, P1-G.  And so on.  Keeps both players invested in
 * all four corners of the board — you can't write off "your" bad
 * colour because next round it's your opponent's bad colour.
 */
export const ROTATING_2P: VariantFactory = () => ({
  ...CLASSIC(),
  meta: { title: "Rotating 2P — pairs swap every cycle" },
  seating: {
    colors: CLASSIC_COLORS,
    turnOrder: [0, 1, 2, 3],
    playerCount: 2,
    colorRotation: [[0], [1], [0, 1], [1, 0]],
  },
});

/**
 * Blokus Duo — the official 2-player product.
 *
 * 14×14, two colours, anchors INSIDE the board at (4,4) and (9,9)
 * rather than at the corners.  Interior anchors mean both players
 * grow outward and collide in the middle from turn one.  Faster,
 * more aggressive game than Classic 2P.
 */
export const DUO: VariantFactory = () => ({
  version: 1,
  meta: { title: "Duo" },
  board: {
    name: "Duo 14×14",
    width: 14,
    height: 14,
    anchors: [
      { colorIndex: 0, cell: [4, 4], mode: "cover" },
      { colorIndex: 1, cell: [9, 9], mode: "cover" },
    ],
  },
  pieces: STANDARD_PIECES,
  seating: {
    // Duo uses purple and orange in the physical product, but we
    // stick with the first two classic colours for palette reuse.
    // Variant editor can re-skin.
    colors: CLASSIC_COLORS.slice(0, 2),
    turnOrder: [0, 1],
    playerCount: 2,
    colorRotation: [[0], [1]],
  },
  rules: [STANDARD_RULE],
  scoring: STANDARD_SCORING,
  moves: [],
  result: "in-progress",
});

/**
 * Blokus Junior — smaller board, no bonuses, simpler scoring.
 *
 * The physical Junior product also uses a reduced piece set (only
 * the 1-4 cell pieces, doubled), but we ship the full 21 here and
 * let the variant editor trim it.  Zero bonuses is the defining
 * simplification: score is purely −(cells in hand), nothing to
 * track about what order you played in.
 */
export const JUNIOR: VariantFactory = () => ({
  ...CLASSIC(),
  meta: { title: "Junior — no bonuses" },
  board: {
    name: "Junior 14×14",
    width: 14,
    height: 14,
    anchors: cornerAnchors(14, 14),
  },
  scoring: {
    allPlacedBonus: 0,
    monominoLastBonus: 0,
    monominoId: "I1",
  },
});

// ---------------------------------------------------------------------------
//  Catalogue for the variant picker
// ---------------------------------------------------------------------------

export interface VariantEntry {
  label: string;
  build: VariantFactory;
}

export const VARIANTS: Record<string, VariantEntry> = {
  classic:     { label: "Classic (4 players)",      build: CLASSIC },
  classic2p:   { label: "Classic — 2 players",      build: CLASSIC_2P },
  rotating2p:  { label: "Rotating 2P",              build: ROTATING_2P },
  duo:         { label: "Duo",                      build: DUO },
  junior:      { label: "Junior",                   build: JUNIOR },
};

export const DEFAULT_VARIANT = "classic";

/** Editor-enforced board size bounds.
 *  Lower: a pentomino can be 5 cells long; a 4-wide board can't hold
 *         the I-pentomino in its long orientation.  5 is the floor.
 *  Upper: beyond ~30 the cell size on a laptop screen drops below
 *         the point where you can tell pieces apart.  Not an engine
 *         limit — raise this if you want a 50×50 arena. */
export const MIN_BOARD_SIZE = 5;
export const MAX_BOARD_SIZE = 30;
