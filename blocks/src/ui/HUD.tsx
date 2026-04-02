/**
 * Top bar.  Turn indicator, pass/undo, new-game menu.
 *
 * The turn chip shows BOTH current colour and current player —
 * "⬤ Yellow — Player 2" — because with seat rotation the colour
 * alone doesn't tell a hotseat player whether it's their turn.
 * The chip's dot is filled with the colour's hex so you can glance
 * at it without reading.
 *
 * Pass is a confirm-gated button because in standard Blokus passing
 * is irreversible (you're out for the game).  The plan says to gate
 * it on `hasAnyLegalMove` — we show a warning instead of disabling
 * outright, since a player might legitimately want to resign early.
 *
 * The variant menu is a plain <select> for now.  Real menu-in-a-
 * popover chrome can land with the pages task; a native select is
 * keyboard-accessible and zero-dependency.
 */

import { useState } from "react";
import { Link } from "react-router-dom";
import { isFirstMove } from "../engine/state";
import { VARIANTS } from "../presets";
import {
  useCurrentColor,
  useCurrentPlayer,
  useGameStore,
} from "../store/gameStore";
import { theme } from "../styles/theme";

export function HUD() {
  const seating = useGameStore((s) => s.seating);
  const gameOver = useGameStore((s) => s.gameOver);
  const moveLog = useGameStore((s) => s.moveLog);
  const passTurn = useGameStore((s) => s.passTurn);
  const undo = useGameStore((s) => s.undo);
  const newGame = useGameStore((s) => s.newGame);
  const exportRecord = useGameStore((s) => s.exportGameRecord);

  const color = useCurrentColor();
  const player = useCurrentPlayer();

  // Check whether the current colour actually has moves — passing
  // when you don't have to is almost always a mistake.  Doing this
  // inline rather than caching in the store because it only runs on
  // HUD render, and hasAnyLegalMove short-circuits on the first hit.
  const canStillPlay = useGameStore((s) => {
    if (s.gameOver) return false;
    const first = isFirstMove(s.gameState, color);
    return s.ruleset.hasAnyLegalMove(s.gameState, color, s.shapes, first);
  });

  const [confirmPass, setConfirmPass] = useState(false);

  const colorDef = seating.colors.find((c) => c.index === color);
  const colorName = colorDef?.name ?? `Colour ${color}`;
  const colorHex = colorDef?.hex ?? theme.cellUnknown;

  function doExport() {
    const rec = exportRecord();
    const blob = new Blob([JSON.stringify(rec, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${rec.meta?.title ?? "blocks-game"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <header className="hud">
      {/* --- turn chip --------------------------------------------- */}
      <div className="hud-turn">
        {gameOver ? (
          <span className="hud-chip hud-chip-over">Game over</span>
        ) : (
          <span className="hud-chip">
            <span className="hud-dot" style={{ background: colorHex }} />
            {colorName} — Player {player + 1}
          </span>
        )}
      </div>

      {/* --- actions ----------------------------------------------- */}
      <div className="hud-actions">
        <button
          type="button"
          onClick={undo}
          disabled={moveLog.length === 0}
          title="Undo last placement (Ctrl+Z)"
        >
          Undo
        </button>

        {/* Pass — two-click confirm because it's irreversible.  The
            auto-pass loop handles the "no moves left" case; this
            button is for voluntary surrender. */}
        {!confirmPass ? (
          <button
            type="button"
            onClick={() => setConfirmPass(true)}
            disabled={gameOver}
            title={
              canStillPlay
                ? "You still have legal moves — passing ends your game!"
                : "Pass (you have no legal moves anyway)"
            }
          >
            Pass
          </button>
        ) : (
          <span className="hud-confirm">
            {canStillPlay && <em>You can still play! </em>}
            Really pass?
            <button type="button" onClick={() => { passTurn(); setConfirmPass(false); }}>
              Yes
            </button>
            <button type="button" onClick={() => setConfirmPass(false)}>
              No
            </button>
          </span>
        )}
      </div>

      {/* --- game menu --------------------------------------------- */}
      <div className="hud-menu">
        <select
          defaultValue=""
          onChange={(e) => {
            if (e.target.value !== "") newGame(e.target.value);
            e.target.value = "";  // reset so re-picking same variant fires again
          }}
          title="Start a new game"
        >
          <option value="" disabled>New game…</option>
          {Object.entries(VARIANTS).map(([key, entry]) => (
            <option key={key} value={key}>{entry.label}</option>
          ))}
        </select>
        <button type="button" onClick={doExport} title="Download game as JSON">
          Export
        </button>
        <Link to="/variants" className="hud-link">Variants</Link>
      </div>
    </header>
  );
}
