/**
 * Manim visual palette, lifted verbatim from manim-chess/board.py and
 * manimlib constants.  Both view layers consume these.
 */

export const theme = {
  // --- tiles (board.py lines 66-67) ---------------------------------
  lightTile: "#E8D5B5", // cream
  darkTile: "#8B6F47", // walnut

  // --- pieces (board.py lines 68-69) --------------------------------
  whitePiece: "#FFFFFF",
  blackPiece: "#2D2D2D",

  // --- highlights (board.py:highlight_legal) ------------------------
  quietMove: "#FFFF00", // manim YELLOW — dot on empty legal squares
  captureMove: "#FC6255", // manim RED    — ring on capture squares
  selection: "#58C4DD", // manim BLUE   — ring on selected piece

  // --- scene --------------------------------------------------------
  background: "#000000", // manim default
  hudText: "#FFFFFF",

  // --- 2D-only ------------------------------------------------------
  ghostTileOpacity: 0.25, // wrapping preview tiles past periodic edges
} as const;

/** Port of board.py:_PIECE_LIFT — how far above the shell surface
 *  (along the outward normal) pieces and markers sit so they win the
 *  depth test against the tile meshes. */
export const PIECE_LIFT = 0.03;

/** Port of board.py:_PIECE_SCALE — piece height relative to one tile. */
export const PIECE_SCALE = 0.7;

/** Marker radii (relative to tile size), from board.py:highlight_legal. */
export const MARKER = {
  quietRadius: 0.1,
  captureRadius: 0.28,
  selectRadius: 0.32,
} as const;
