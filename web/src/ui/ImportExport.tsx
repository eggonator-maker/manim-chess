/**
 * Preset picker + JSON import/export.
 *
 * Import: <input type=file> → JSON.parse → store.loadGameRecord.
 * Export: store.exportGameRecord → Blob → <a download>.
 *
 * No validation on import yet — a malformed file will throw in
 * loadGameRecord() and the error surfaces in the console.  v1.1:
 * wrap in try/catch + toast.
 */

import { useRef } from "react";
import { MAX_BOARD_SIZE, MIN_BOARD_SIZE, PRESETS } from "../presets";
import type { GameRecord } from "../schemas";
import { useGameStore } from "../store/gameStore";

export function ImportExport() {
  const newGame = useGameStore((s) => s.newGame);
  const restart = useGameStore((s) => s.restart);
  // Gate the New button on "something to restart from" — at ply 0
  // in play mode, restarting is a no-op and a live button that does
  // nothing reads as broken.  gameOver counts as dirty even at ply 0
  // (a custom position can be pre-mated, and you'd want New to work
  // there).  editorMode doesn't count — the restart path routes
  // through hydrate() which nulls gameOver, but editor mode has
  // ALREADY nulled it and you haven't committed anything yet.
  const dirty = useGameStore(
    (s) => s.moveLog.length > 0 || s.gameOver !== null,
  );
  const loadGameRecord = useGameStore((s) => s.loadGameRecord);
  const exportGameRecord = useGameStore((s) => s.exportGameRecord);
  const undo = useGameStore((s) => s.undo);
  const canUndo = useGameStore((s) => s.moveLog.length > 0);
  const presetKey = useGameStore((s) => s.presetKey);
  const boardFiles = useGameStore((s) => s.boardFiles);
  const boardRanks = useGameStore((s) => s.boardRanks);
  const setBoardDims = useGameStore((s) => s.setBoardDims);
  const editorMode = useGameStore((s) => s.editorMode);
  const setEditorMode = useGameStore((s) => s.setEditorMode);

  const fileRef = useRef<HTMLInputElement>(null);

  const onImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const record = JSON.parse(text) as GameRecord;
    loadGameRecord(record);
    // Reset the input so re-selecting the same file fires onChange again.
    e.target.value = "";
  };

  const onExport = () => {
    const record = exportGameRecord();
    const blob = new Blob([JSON.stringify(record, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    a.download = `${record.board.topology}-game-${stamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="toolbar">
      {/* Controlled, not fire-and-reset.  Shows which preset is active;
          empty string = imported game (no preset).  Switching preset
          keeps the current board size. */}
      <select
        value={presetKey ?? ""}
        onChange={(e) => newGame(e.target.value)}
        title="Board topology"
      >
        {presetKey === null && (
          <option value="" disabled>
            (imported)
          </option>
        )}
        {Object.entries(PRESETS).map(([key, entry]) => (
          <option key={key} value={key}>
            {entry.label}
          </option>
        ))}
      </select>

      {/* Two spinners: files × ranks.  Each fires independently so you
          can stretch one axis without touching the other.  Disabled
          for imported games — no preset factory to rebuild from.
          Spinning either one nukes the game in progress (intentional;
          can't port a position onto a different-shaped board). */}
      <label className="size-picker" title="Board dimensions (files × ranks)">
        <input
          type="number"
          min={MIN_BOARD_SIZE}
          max={MAX_BOARD_SIZE}
          value={boardFiles}
          disabled={presetKey === null}
          onChange={(e) => setBoardDims({ files: e.target.valueAsNumber })}
          aria-label="Files (board width)"
        />
        ×
        <input
          type="number"
          min={MIN_BOARD_SIZE}
          max={MAX_BOARD_SIZE}
          value={boardRanks}
          disabled={presetKey === null}
          onChange={(e) => setBoardDims({ ranks: e.target.valueAsNumber })}
          aria-label="Ranks (board height)"
        />
      </label>

      <button
        onClick={restart}
        disabled={!dirty}
        title="Start over from this position's beginning"
      >
        New
      </button>

      <button onClick={undo} disabled={!canUndo} title="Undo last move (u)">
        Undo
      </button>

      {/* Setup toggle.  This is the ONLY door into the position editor
          — `editorMode` has no direct setter anywhere else in the UI,
          so there's no way to land in editor mode without this button's
          .active class telling you so.  (Well, except the side effect
          in loadCustomPreset that flips it OFF.  But never ON silently.) */}
      <button
        className={editorMode ? "active" : ""}
        onClick={() => setEditorMode(!editorMode)}
        title={
          editorMode
            ? "Exit setup mode and start playing this position"
            : "Enter setup mode — paint pieces, save custom positions"
        }
      >
        Setup
      </button>

      <button onClick={() => fileRef.current?.click()} title="Import game JSON">
        Import
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="application/json"
        onChange={onImport}
        style={{ display: "none" }}
      />

      <button onClick={onExport} title="Export game to JSON">
        Export
      </button>
    </div>
  );
}
