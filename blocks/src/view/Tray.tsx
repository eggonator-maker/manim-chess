/**
 * The piece tray — the current colour's hand.
 *
 * One mini-SVG per remaining piece, rendered at orientation 0.  Click
 * to select (or deselect if already selected).  The selected piece
 * gets a highlight ring.
 *
 * Pieces are sorted by size then id, so the tray has a predictable
 * layout that doesn't reshuffle as pieces get placed.  The monomino
 * is always top-left; pentominoes always bottom rows.
 *
 * When the turn advances, the tray re-renders for the NEW colour —
 * hotseat means one tray component cycles through everyone.  The
 * colour of the mini-piece fills changes so the tray visually "belongs"
 * to whoever's up.
 */

import { useMemo } from "react";
import type { Cell, CompiledShape } from "../engine/types";
import { useCurrentColor, useGameStore } from "../store/gameStore";
import { theme, TRAY_CELL_PX } from "../styles/theme";

/** Bounding box of a normalized cell list.  Orientations are
 *  pre-normalized to min=(0,0), so this is just max+1. */
function bbox(cells: ReadonlyArray<Cell>): { w: number; h: number } {
  let maxX = 0, maxY = 0;
  for (const [x, y] of cells) {
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { w: maxX + 1, h: maxY + 1 };
}

export function Tray() {
  const shapes = useGameStore((s) => s.shapes);
  const hands = useGameStore((s) => s.gameState.hands);
  const seating = useGameStore((s) => s.seating);
  const selectedPiece = useGameStore((s) => s.selectedPiece);
  const orientation = useGameStore((s) => s.orientation);
  const selectPiece = useGameStore((s) => s.selectPiece);
  const gameOver = useGameStore((s) => s.gameOver);
  const color = useCurrentColor();

  const colorDef = seating.colors.find((c) => c.index === color);
  const hex = colorDef?.hex ?? theme.cellUnknown;

  // Every shape the current colour still has, sorted for stable layout.
  const handShapes = useMemo(() => {
    const hand = hands.get(color);
    if (hand === undefined) return [];
    const out: CompiledShape[] = [];
    for (const id of hand) {
      const shape = shapes.get(id);
      if (shape !== undefined) out.push(shape);
    }
    // Size-major sort (monomino first, pentominoes last), then
    // alphabetical within a size.  Matches the physical tray layout.
    return out.sort((a, b) => a.size - b.size || a.id.localeCompare(b.id));
  }, [hands, color, shapes]);

  if (gameOver) {
    return <div className="tray tray-empty">Game over</div>;
  }
  if (handShapes.length === 0) {
    return <div className="tray tray-empty">{colorDef?.name} has placed everything</div>;
  }

  return (
    <div className="tray">
      {handShapes.map((shape) => {
        const selected = selectedPiece === shape.id;
        // Selected piece renders at the LIVE orientation so rotating
        // with R/F gives immediate feedback in the tray — otherwise
        // you're spinning blind until the mouse finds the board.
        // Unselected pieces stay at orientation 0 (the canonical pose).
        const cells = selected
          ? shape.orientations[orientation]!
          : shape.orientations[0]!;
        const { w, h } = bbox(cells);
        // Fixed-box layout: every piece gets a 5×5-cell tile so the
        // grid aligns regardless of piece shape.  Piece is centred
        // within.  5 is the max polyomino dimension in the standard
        // set; custom pieces larger than 5 in either axis will clip,
        // which is acceptable — they're visible enough to click.
        const TILE = 5;
        const offX = (TILE - w) / 2;
        const offY = (TILE - h) / 2;

        return (
          <button
            key={shape.id}
            className={`tray-piece${selected ? " tray-piece-selected" : ""}`}
            onClick={() => selectPiece(shape.id)}
            title={shape.name}
            type="button"
          >
            <svg
              width={TILE * TRAY_CELL_PX}
              height={TILE * TRAY_CELL_PX}
              viewBox={`0 0 ${TILE * TRAY_CELL_PX} ${TILE * TRAY_CELL_PX}`}
            >
              {cells.map(([x, y], i) => (
                <rect
                  key={i}
                  x={(x + offX) * TRAY_CELL_PX}
                  y={(y + offY) * TRAY_CELL_PX}
                  width={TRAY_CELL_PX}
                  height={TRAY_CELL_PX}
                  fill={hex}
                  stroke={theme.cellBorder}
                  strokeWidth={1}
                />
              ))}
            </svg>
          </button>
        );
      })}
    </div>
  );
}
