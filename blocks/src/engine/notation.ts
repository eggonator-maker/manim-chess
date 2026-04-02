/**
 * Placement notation.  Compact, human-readable, round-trips.
 *
 * Format:
 *   "{color}:{pieceId}@{col},{row}:{orient}"   — a placement
 *   "{color}:pass"                             — a pass
 *
 * Examples:
 *   "0:F5@7,12:3"   colour 0 places F-pentomino at (7,12), orientation 3
 *   "2:I1@0,0:0"    colour 2 places monomino at (0,0), only orientation
 *   "1:pass"        colour 1 passes
 *
 * `@` separates piece from position, `:` separates the three fields.
 * Piece ids can contain letters and digits but not `@` or `:` — the
 * editor enforces that at save time.  Anchor coords are comma-joined,
 * mirroring cellKey().
 *
 * No validation here beyond basic shape — `parseNotation` trusts its
 * input to be well-formed (it came from `encodeNotation` or a saved
 * record that already passed schema validation).  Malformed strings
 * throw; don't pass user freetext through here without validating
 * first.
 */

import type { Cell, ColorIndex, PieceId } from "./types";

export interface ParsedPlacement {
  kind: "place";
  colorIndex: ColorIndex;
  pieceId: PieceId;
  anchor: Cell;
  orientation: number;
}

export interface ParsedPass {
  kind: "pass";
  colorIndex: ColorIndex;
}

export type ParsedNotation = ParsedPlacement | ParsedPass;

export function encodePlacement(
  color: ColorIndex,
  pieceId: PieceId,
  anchor: Cell,
  orientation: number,
): string {
  return `${color}:${pieceId}@${anchor[0]},${anchor[1]}:${orientation}`;
}

export function encodePass(color: ColorIndex): string {
  return `${color}:pass`;
}

export function parseNotation(s: string): ParsedNotation {
  // Split on the FIRST colon to peel off the colour.  Piece ids don't
  // contain colons (enforced at editor save) but doing a full split
  // and reassembling would be fragile — better to index.
  const firstColon = s.indexOf(":");
  if (firstColon < 0) throw new Error(`malformed notation: ${s}`);
  const colorIndex = Number(s.slice(0, firstColon));
  const rest = s.slice(firstColon + 1);

  if (rest === "pass") {
    return { kind: "pass", colorIndex };
  }

  // rest = "{pieceId}@{col},{row}:{orient}"
  const at = rest.indexOf("@");
  const lastColon = rest.lastIndexOf(":");
  if (at < 0 || lastColon < 0 || lastColon <= at) {
    throw new Error(`malformed notation: ${s}`);
  }
  const pieceId = rest.slice(0, at);
  const coordStr = rest.slice(at + 1, lastColon);
  const orientation = Number(rest.slice(lastColon + 1));

  const comma = coordStr.indexOf(",");
  if (comma < 0) throw new Error(`malformed notation: ${s}`);
  const col = Number(coordStr.slice(0, comma));
  const row = Number(coordStr.slice(comma + 1));

  if (!Number.isFinite(colorIndex) || !Number.isFinite(col) ||
      !Number.isFinite(row) || !Number.isFinite(orientation)) {
    throw new Error(`malformed notation: ${s}`);
  }

  return {
    kind: "place",
    colorIndex,
    pieceId,
    anchor: [col, row],
    orientation,
  };
}
