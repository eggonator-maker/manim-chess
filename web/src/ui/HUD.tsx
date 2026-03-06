/**
 * Status bar.  Port of interactive.py:_update_hud.
 *
 * Shows: whose turn · check status · terminal result · move count.
 * Same message-building logic as the manim HUD, minus the engine hints
 * (no engine in MVP).
 */

import { Color } from "../engine/types";
import { useGameStore } from "../store/gameStore";

export function HUD() {
  const turn = useGameStore((s) => s.gameState.turn);
  const gameOver = useGameStore((s) => s.gameOver);
  const plies = useGameStore((s) => s.moveLog.length);
  const ruleset = useGameStore((s) => s.ruleset);
  const gameState = useGameStore((s) => s.gameState);
  const boardName = useGameStore((s) => s.record.board.name);
  const editorMode = useGameStore((s) => s.editorMode);

  // Check probe has to short-circuit on editorMode, not just skip
  // the display.  `isInCheck` with zero kings on the board isn't
  // defined, and the very first thing a user does in setup mode is
  // hit "Clear all".
  const inCheck = !editorMode && !gameOver && ruleset.isInCheck(gameState);
  const turnName = turn === Color.WHITE ? "white" : "black";
  const dot = turn === Color.WHITE ? "●" : "○";

  let status: string;
  if (editorMode) {
    status = "SETUP — click a tile to paint";
  } else if (gameOver === "checkmate") {
    const winner = turn === Color.WHITE ? "black" : "white";
    status = `CHECKMATE — ${winner} wins (${plies} plies)`;
  } else if (gameOver === "stalemate") {
    status = `STALEMATE — draw (${plies} plies)`;
  } else if (gameOver === "insufficient-material") {
    status = `DRAW — insufficient material (${plies} plies)`;
  } else {
    status = `${dot} ${turnName} to move${inCheck ? " (in check!)" : ""}`;
  }

  return (
    <div className="hud">
      <span className="hud-board">{boardName}</span>
      <span className={"hud-status" + (editorMode ? " hud-setup" : "")}>
        {status}
      </span>
      {!editorMode && <span className="hud-plies">ply {plies}</span>}
    </div>
  );
}
