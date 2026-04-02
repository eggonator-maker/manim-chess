/**
 * The board.  One <svg> with a <rect> per cell, coloured by occupancy.
 *
 * Same store-driven pattern as chess Board2D — this component is a
 * pure render of store state + a dispatch surface.  No local state.
 *
 * Coordinates: col increases rightward, row increases downward.
 * Screen-natural — no rank-flip.  Cell (0,0) is the top-left rect.
 *
 * Anchor cells get a small dot so a new player can see where to
 * start.  The dot fades once that colour has placed (the anchor rule
 * no longer applies) so the board isn't cluttered mid-game.
 */

import { useMemo } from "react";
import { cellKey, type Cell } from "../engine/types";
import { useGameStore } from "../store/gameStore";
import { CELL_PX, theme } from "../styles/theme";
import { GhostPiece } from "./GhostPiece";

export function Board() {
  const board = useGameStore((s) => s.record.board);
  const seating = useGameStore((s) => s.seating);
  const occupied = useGameStore((s) => s.gameState.occupied);
  const playCounts = useGameStore((s) => s.gameState.playCounts);
  const clickCell = useGameStore((s) => s.clickCell);
  const setHover = useGameStore((s) => s.setHover);

  const { width, height } = board;
  const svgW = width * CELL_PX;
  const svgH = height * CELL_PX;

  // colorIndex → hex lookup, rebuilt only when seating changes.
  const colorHex = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of seating.colors) m.set(c.index, c.hex);
    return m;
  }, [seating]);

  // Flatten the grid once.  This is pure and cheap; memoizing on
  // width×height means it only rebuilds on variant switch.
  const cells = useMemo(() => {
    const out: Cell[] = [];
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) out.push([c, r]);
    }
    return out;
  }, [width, height]);

  // Which anchors should still show their hint dot.
  const liveAnchors = board.anchors.filter(
    (a) => (playCounts.get(a.colorIndex) ?? 0) === 0,
  );

  return (
    <div className="board-wrap">
      <svg
        width={svgW}
        height={svgH}
        viewBox={`0 0 ${svgW} ${svgH}`}
        onMouseLeave={() => setHover(null)}
        // Block the browser's text-selection drag on the grid — we want
        // mouse-down-and-move to eventually become a drag-place gesture.
        style={{ userSelect: "none" }}
      >
        {/* Background cells */}
        <g>
          {cells.map((cell) => {
            const key = cellKey(cell);
            const owner = occupied.get(key);
            const fill = owner !== undefined
              ? colorHex.get(owner) ?? theme.cellUnknown
              : theme.cellEmpty;
            return (
              <rect
                key={key}
                x={cell[0] * CELL_PX}
                y={cell[1] * CELL_PX}
                width={CELL_PX}
                height={CELL_PX}
                fill={fill}
                stroke={theme.cellBorder}
                strokeWidth={1}
                onClick={() => clickCell(cell)}
                onMouseEnter={() => setHover(cell)}
              />
            );
          })}
        </g>

        {/* Anchor hint dots — drawn UNDER the ghost so the ghost
            occludes its own anchor when covering it (satisfying
            feedback: the dot vanishes under a legal first-move hover). */}
        <g pointerEvents="none">
          {liveAnchors.map((a) => (
            <circle
              key={`anchor-${a.colorIndex}`}
              cx={a.cell[0] * CELL_PX + CELL_PX / 2}
              cy={a.cell[1] * CELL_PX + CELL_PX / 2}
              r={CELL_PX * 0.15}
              fill={colorHex.get(a.colorIndex) ?? theme.cellUnknown}
              opacity={0.6}
            />
          ))}
        </g>

        {/* Ghost overlay — transparent to mouse events so the cell
            underneath still gets onClick/onMouseEnter. */}
        <GhostPiece />
      </svg>
    </div>
  );
}
