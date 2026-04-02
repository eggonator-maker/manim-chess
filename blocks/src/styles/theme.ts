/**
 * Visual constants.  The four Blokus piece colours are NOT here —
 * those live in `SeatDefinition.colors[].hex` because they're part
 * of the variant config (a custom variant can re-skin its colours).
 * This file is just the chrome: board greys, ghost tints, sizing.
 *
 * Same flat-object-plus-constants pattern as chess theme.ts — no
 * theme provider, no CSS-in-JS.  Components read `theme.x` directly
 * and CSS reads matching custom properties defined in global.css.
 */

/** Board cell edge, in CSS px.  The whole SVG coordinate system is
 *  derived from this — a 20×20 board is a 560×560 <svg>.  28 is the
 *  sweet spot: big enough that a pentomino's shape reads clearly,
 *  small enough that Classic fits on a 13" laptop without scrolling. */
export const CELL_PX = 28;

/** Tray mini-piece cell edge.  5-cell tiles at this size give ~60px
 *  per tray button — comfortable click target, fits 21 pieces in a
 *  reasonable footprint below the board. */
export const TRAY_CELL_PX = 12;

export const theme = {
  // --- board surface ---------------------------------------------------
  /** Empty cell fill.  Warm grey so the brightly-coloured pieces pop. */
  cellEmpty: "#ece9e4",
  /** 1px grid lines between cells. */
  cellBorder: "#c9c4bc",
  /** Fallback when a cell's colour index has no match in seating.colors.
   *  Should only show up on malformed state — screams "bug". */
  cellUnknown: "#ff00ff",

  // --- ghost (hover preview) -------------------------------------------
  /** Fallback legal-ghost fill when the current colour has no hex
   *  (shouldn't happen with well-formed seating).  Greenish-go. */
  ghostLegal: "#4caf50",
  /** Illegal-ghost footprint.  Muted red, not fire-engine — the
   *  conflict-pulse outlines are what should draw the eye. */
  ghostIllegal: "#b84a4a",
  /** Conflict-pulse stroke.  Brighter red than the footprint so the
   *  "here's what's stopping you" cells win the visual hierarchy. */
  conflict: "#e53935",

  // --- tooltip (SVG <text> above the hover cell) -----------------------
  /** Fill colour for the reason text. */
  tooltipText: "#ffffff",
  /** Stroke colour behind the text (paintOrder=stroke gives a cheap
   *  outline so white text reads over any board region). */
  tooltipStroke: "#1a1a1a",

  // --- chrome ----------------------------------------------------------
  /** App background.  Slightly darker than cellEmpty so the board
   *  lifts off the page. */
  bg: "#f5f3f0",
  /** Panel backgrounds (score panel, move log, tray). */
  panel: "#ffffff",
  panelBorder: "#d8d4cd",
  /** Primary text. */
  text: "#2a2a2a",
  textMuted: "#7a7a7a",
  /** Button states. */
  button: "#ffffff",
  buttonHover: "#f0ede8",
  buttonBorder: "#c9c4bc",
  /** Selection ring on tray pieces. */
  accent: "#2e6bd6",   // same as Blue — brand-ish without introducing a 5th hue
} as const;
