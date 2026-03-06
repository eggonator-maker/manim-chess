/**
 * Saved custom-position list.  Always mounted (sidebar, above MoveLog)
 * — you load a preset from play mode just as often as from edit mode,
 * and gating it behind the Setup toggle would be two clicks where one
 * should do.
 *
 * The board label comes from `preset.record.board.name`, already
 * baked at save time by the preset factories ("Torus 8×8" etc.).  No
 * re-derivation here; would just be another place for the string
 * format to drift.
 *
 * Delete is click-through, no confirm dialog.  These are cheap to
 * recreate and live only in localStorage — the cost of an accidental
 * delete is low, and a confirm-on-every-delete is worse UX than the
 * rare misclick.  The button sits at the far right so you don't fat-
 * finger it reaching for Load.
 */

import { useGameStore } from "../store/gameStore";

export function PresetLibrary() {
  const customPresets = useGameStore((s) => s.customPresets);
  const loadCustomPreset = useGameStore((s) => s.loadCustomPreset);
  const deleteCustomPreset = useGameStore((s) => s.deleteCustomPreset);

  return (
    <div className="preset-lib">
      <div className="movelog-header">Custom Positions</div>
      {customPresets.length === 0 && (
        <div className="movelog-empty">none saved</div>
      )}
      {customPresets.map((p) => (
        <div key={p.id} className="preset-row">
          <div className="preset-info">
            <div className="preset-name" title={p.name}>
              {p.name}
            </div>
            <div className="preset-board">
              {p.record.board.name}
              {p.author && ` · ${p.author}`}
            </div>
          </div>
          <button
            className="preset-btn"
            onClick={() => loadCustomPreset(p.id)}
            title="Load this position and start playing"
          >
            Load
          </button>
          <button
            className="preset-btn preset-del"
            onClick={() => deleteCustomPreset(p.id)}
            title="Delete this preset"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
