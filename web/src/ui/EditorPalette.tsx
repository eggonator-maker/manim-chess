/**
 * Position-editor brush palette + save bar.
 *
 * Sits as a DOM sibling of the board inside `.board-area`, same
 * pattern as CameraOverlay: root is `pointer-events: none` so the
 * empty three-quarters don't swallow tile clicks, the panel opts back
 * in.  Top-left corner (CameraOverlay owns bottom-right) so the two
 * never overlap, and both stay usable while editing — you want to
 * orbit a torus to see the far side before painting it.
 *
 * The brush grid is built from `pieceDefs`, not a hard-coded list of
 * six IDs.  A fairy-piece variant that ships a seventh PieceDefinition
 * gets a seventh column here for free, with whatever glyph that def
 * declares.  Same source of truth the board renderers draw from —
 * you can't get a "palette shows X but board draws Y" mismatch.
 *
 * Component self-gates on `editorMode` rather than being conditionally
 * mounted by App.  Keeps the mount point unconditional so App.tsx
 * doesn't need its own editorMode subscription, and means the
 * unsubscribe/resubscribe churn of flipping the mode is confined here.
 */

import { useState } from "react";
import { Color } from "../engine/types";
import { useGameStore, type EditorBrush } from "../store/gameStore";

/** Structural equality for brush comparison — two brush objects with
 *  the same typeId/color should highlight the same button even if
 *  they're different object identities (which they will be, since the
 *  button onClick builds a fresh literal). */
function brushEq(a: EditorBrush, b: EditorBrush): boolean {
  if (a === "erase" || b === "erase") return a === b;
  return a.typeId === b.typeId && a.color === b.color;
}

export function EditorPalette() {
  const editorMode = useGameStore((s) => s.editorMode);
  const editorBrush = useGameStore((s) => s.editorBrush);
  const pieceDefs = useGameStore((s) => s.pieceDefs);
  const turn = useGameStore((s) => s.gameState.turn);
  const setEditorBrush = useGameStore((s) => s.setEditorBrush);
  const clearBoard = useGameStore((s) => s.clearBoard);
  const setTurn = useGameStore((s) => s.setTurn);
  const saveCustomPreset = useGameStore((s) => s.saveCustomPreset);
  const players = useGameStore((s) => s.players);

  // Local-only draft name.  Doesn't belong in the zustand store —
  // it's a text input's working buffer, the store only cares about
  // the committed name at save time.
  const [name, setName] = useState("");
  const [author, setAuthor] = useState("");

  if (!editorMode) return null;

  const defs = [...pieceDefs.values()];

  // Author choices = the two seat names, deduped, empties dropped.
  // If both seats are empty the <select> shows only the "—" option
  // and the preset saves with author="" — same as pre-feature.  We
  // don't auto-default the select to the first seat because "Alice
  // accidentally credited with Bob's preset" is worse than "preset
  // has no author"; make it a deliberate pick.
  const authorOptions = [...new Set([players.white, players.black])].filter(Boolean);

  const onSave = () => {
    const n = name.trim();
    if (!n) return;
    saveCustomPreset(n, author);
    setName(""); // ready for the next one
  };

  return (
    <div className="ed-overlay">
      <div className="ed-panel">
        {/* --- brush grid -------------------------------------------- */}
        {/* One row per color.  pieceDefs iteration order is insertion
            order (K,Q,R,B,N,P for the standard set) — matches the FIDE
            convention and matches the order these glyphs appear in
            piece dropdown menus everywhere else in the chess world. */}
        <div
          className="ed-brushes"
          style={{ gridTemplateColumns: `repeat(${defs.length}, 32px)` }}
        >
          {([Color.WHITE, Color.BLACK] as const).map((color) =>
            defs.map((def) => {
              const brush: EditorBrush = { typeId: def.id, color };
              const glyph =
                color === Color.WHITE ? def.glyphs.white : def.glyphs.black;
              return (
                <button
                  key={`${def.id}-${color}`}
                  className={
                    "ed-brush" +
                    (brushEq(editorBrush, brush) ? " active" : "")
                  }
                  onClick={() => setEditorBrush(brush)}
                  title={`${color === Color.WHITE ? "White" : "Black"} ${def.name}`}
                >
                  {glyph}
                </button>
              );
            }),
          )}
        </div>

        {/* --- tool row ---------------------------------------------- */}
        <div className="ed-tools">
          <button
            className={"ed-brush" + (editorBrush === "erase" ? " active" : "")}
            onClick={() => setEditorBrush("erase")}
            title="Erase — click a tile to remove its piece"
          >
            ✕
          </button>
          <button
            className="ed-btn"
            onClick={clearBoard}
            title="Remove every piece from the board"
          >
            Clear all
          </button>
          <div className="ed-turn">
            <span className="ed-label">to move:</span>
            {/* One segmented toggle rather than two radio buttons — same
                idiom as the 2D/3D ViewToggle, so the user already knows
                "blue means active". */}
            <button
              className={turn === Color.WHITE ? "active" : ""}
              onClick={() => setTurn(Color.WHITE)}
            >
              ● white
            </button>
            <button
              className={turn === Color.BLACK ? "active" : ""}
              onClick={() => setTurn(Color.BLACK)}
            >
              ○ black
            </button>
          </div>
        </div>

        {/* --- save bar ---------------------------------------------- */}
        <div className="ed-save">
          <input
            type="text"
            placeholder="Preset name…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            // Enter-to-save.  The global key listener in App already
            // bails on INPUT targets, so typing "u" here doesn't fire
            // an undo behind your back.
            onKeyDown={(e) => e.key === "Enter" && onSave()}
          />
          <select
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
            title="Author — who built this position"
          >
            <option value="">—</option>
            {authorOptions.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
          <button
            className="ed-btn"
            onClick={onSave}
            disabled={!name.trim()}
            title="Save current board as a custom starting position"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
