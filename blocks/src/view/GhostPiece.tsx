/**
 * Ghost overlay — where the selected piece WOULD land.
 *
 * Two layers, both pointerEvents="none" so the board beneath gets
 * the clicks:
 *
 *   1. Footprint — the cells the piece would occupy.  Always in the
 *      CURRENT COLOUR'S hue so you never lose track of whose piece
 *      it is; legal vs not reads as a SHADE difference (bright and
 *      opaque = go, dull and washed-out = no).
 *
 *   2. Conflict pulse — when illegal AND there are specific cells to
 *      blame, outline them in red with a CSS pulse.  These are
 *      usually NOT footprint cells — they're the board cells CAUSING
 *      the rejection (the edge of your existing piece that you're
 *      illegally touching, or the anchor you're supposed to cover).
 *      The footprint staying in your colour while the pulse is red
 *      makes the separation obvious: your piece, their problem.
 *
 * Rendered inside the Board's <svg> so it shares the coordinate
 * system.  Bails to null when there's nothing to show.
 */

import { translate } from "../engine/types";
import { useCurrentColor, useGameStore } from "../store/gameStore";
import { CELL_PX, theme } from "../styles/theme";

/** Human-readable tooltip text per failure reason. */
const REASON_TEXT: Record<string, string> = {
  "out-of-bounds": "piece extends off the board",
  "overlaps": "cells already occupied",
  "missing-anchor": "first piece must cover your starting spot",
  "no-required-contact": "must touch your own colour corner-to-corner",
  "forbidden-contact": "can't touch your own colour edge-to-edge",
};

/** Linear mix between two #rrggbb hexes.  t=0 → a, t=1 → b.
 *  Used to darken (mix toward black) and desaturate (mix toward grey)
 *  the ghost when illegal — keeps the hue recognisable while reading
 *  as "this colour but dead". */
function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const lerp = (ca: number, cb: number) => Math.round(ca + (cb - ca) * t);
  const r = lerp((pa >> 16) & 0xff, (pb >> 16) & 0xff);
  const g = lerp((pa >> 8) & 0xff, (pb >> 8) & 0xff);
  const bl = lerp(pa & 0xff, pb & 0xff);
  return `#${((r << 16) | (g << 8) | bl).toString(16).padStart(6, "0")}`;
}

/** Rough text width — good enough for clamping the tooltip inside
 *  the SVG.  Real measurement would need a DOM node; system-ui at
 *  11px averages ~6px/char which is close enough that the clamp
 *  margin (half a cell) absorbs the error. */
const approxTextWidth = (s: string) => s.length * 6;

export function GhostPiece() {
  const selectedPiece = useGameStore((s) => s.selectedPiece);
  const orientation = useGameStore((s) => s.orientation);
  const hoverCell = useGameStore((s) => s.hoverCell);
  const hoverLegality = useGameStore((s) => s.hoverLegality);
  const shapes = useGameStore((s) => s.shapes);
  const seating = useGameStore((s) => s.seating);
  const board = useGameStore((s) => s.record.board);
  const color = useCurrentColor();

  if (selectedPiece === null || hoverCell === null) return null;

  const shape = shapes.get(selectedPiece);
  const orient = shape?.orientations[orientation];
  if (orient === undefined) return null;

  const footprint = translate(orient, hoverCell);
  const legal = hoverLegality?.ok === true;

  // Ghost always wears the current colour — only the shade shifts.
  // Legal: the hex straight, 55% opacity.  Illegal: same hex pulled
  // 45% toward a dark grey, lower opacity, so it reads as a muddied
  // shadow of the legal ghost rather than a different colour.
  const colorDef = seating.colors.find((c) => c.index === color);
  const baseHex = colorDef?.hex ?? theme.ghostLegal;
  const fill = legal ? baseHex : mixHex(baseHex, "#3a3a3a", 0.45);
  const fillOpacity = legal ? 0.55 : 0.35;
  // Stroke stays close to the true hex in both states so the piece's
  // outline is identifiable even when the fill is washed out.
  const stroke = legal ? baseHex : mixHex(baseHex, "#1a1a1a", 0.25);

  const conflicts = !legal && hoverLegality?.ok === false
    ? hoverLegality.conflicts
    : [];

  // --- tooltip placement: clamp inside the board ----------------------
  // The SVG clips at its viewBox edges.  Near the top row the tooltip
  // (drawn above the cell) vanishes; near the left/right columns a
  // middle-anchored label overhangs.  Fix: flip below when near the
  // top, and clamp x so half-the-text-width never crosses an edge.
  let tipX = 0, tipY = 0;
  let tipText = "";
  if (!legal && hoverLegality?.ok === false) {
    tipText = REASON_TEXT[hoverLegality.reason] ?? hoverLegality.reason;
    const halfW = approxTextWidth(tipText) / 2;
    const svgW = board.width * CELL_PX;

    // x: ideal centre-of-hovered-cell, clamped so [x−halfW, x+halfW]
    // stays inside [margin, svgW−margin].  Margin of 4px stops the
    // paintOrder stroke from kissing the edge.
    const idealX = hoverCell[0] * CELL_PX + CELL_PX / 2;
    tipX = Math.max(halfW + 4, Math.min(svgW - halfW - 4, idealX));

    // y: above the cell if there's room, else below.  "Room" is one
    // whole row — simpler than measuring font ascent and the tooltip
    // is only 11px tall anyway.
    tipY = hoverCell[1] >= 1
      ? hoverCell[1] * CELL_PX - 6               // above
      : (hoverCell[1] + 1) * CELL_PX + 14;       // below (baseline, so +14 not +6)
  }

  return (
    <g pointerEvents="none">
      {/* Footprint */}
      {footprint.map(([c, r], i) => (
        <rect
          key={`g-${i}`}
          x={c * CELL_PX}
          y={r * CELL_PX}
          width={CELL_PX}
          height={CELL_PX}
          fill={fill}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={2}
        />
      ))}

      {/* Conflict pulse — stroke-only rects, inset by half the stroke
          so they don't bleed into neighbouring cells. */}
      {conflicts.map(([c, r], i) => (
        <rect
          key={`c-${i}`}
          className="conflict-pulse"
          x={c * CELL_PX + 1.5}
          y={r * CELL_PX + 1.5}
          width={CELL_PX - 3}
          height={CELL_PX - 3}
          fill="none"
          stroke={theme.conflict}
          strokeWidth={3}
          rx={2}
        />
      ))}

      {/* Tooltip — SVG <title> works but shows on a delay; this is
          instant.  Only shown when illegal. */}
      {tipText !== "" && (
        <text
          x={tipX}
          y={tipY}
          textAnchor="middle"
          fontSize={11}
          fill={theme.tooltipText}
          stroke={theme.tooltipStroke}
          strokeWidth={3}
          paintOrder="stroke"
          style={{ fontFamily: "system-ui, sans-serif" }}
        >
          {tipText}
        </text>
      )}
    </g>
  );
}
