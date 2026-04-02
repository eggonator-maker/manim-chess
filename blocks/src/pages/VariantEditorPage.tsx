/**
 * Variant builder.  Four collapsible sections in a left column, live
 * preview board on the right.  The whole draft lives in local
 * useState — the editor is a scratch surface that only touches the
 * store on [Save].
 *
 * Sections:
 *   1. Pieces  — tick/untick the standard 21, or draw a custom
 *                polyomino on a 7×7 grid.
 *   2. Board   — width/height, click the preview to place anchors.
 *   3. Seating — colour defs, player count, and the rotation grid
 *                (the "who plays which colour on which occurrence"
 *                chip sequences from the plan).
 *   4. Rules   — list of AdjacencyRule with scope/required/forbidden
 *                dropdowns.
 *
 * Validation runs live and lists every failure under the Save
 * button.  Save is gated — greyed until the list is empty.  This is
 * friendlier than a single pass/fail because the user can see the
 * full shopping list of things to fix rather than whack-a-mole.
 *
 * The plan's drag-to-reorder turn sequence is deferred — turnOrder
 * is just [0..colourCount) for now.  That covers every shipped
 * preset and most customs; real reordering can slot in later
 * without a schema change.
 */

import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { isConnected } from "../engine/shapes";
import { CLASSIC, MAX_BOARD_SIZE, MIN_BOARD_SIZE, STANDARD_PIECES } from "../presets";
import type {
  AdjacencyRule,
  Anchor,
  ContactKind,
  GameRecord,
  IntVec2,
  PieceShape,
} from "../schemas";
import { useGameStore } from "../store/gameStore";
import { theme } from "../styles/theme";

// ---------------------------------------------------------------------------
//  Draft state — a mutable-feeling wrapper over an immutable GameRecord.
//  Every edit builds a fresh record object; React's state setter does
//  the rest.  No `immer` — the record is shallow enough that spreads
//  stay readable.
// ---------------------------------------------------------------------------

type Draft = GameRecord;

/** Default colour defs for indices 0..5.  The user tweaks hex/name
 *  per colour; adding a 5th colour just pulls the next default. */
const DEFAULT_COLOR_DEFS = [
  { index: 0, name: "Blue",   hex: "#2e6bd6" },
  { index: 1, name: "Yellow", hex: "#e6c027" },
  { index: 2, name: "Red",    hex: "#d63030" },
  { index: 3, name: "Green",  hex: "#2f9e44" },
  { index: 4, name: "Purple", hex: "#8e44ad" },
  { index: 5, name: "Orange", hex: "#e67e22" },
] as const;

const MIN_COLORS = 2;
const MAX_COLORS = 6;

// ---------------------------------------------------------------------------
//  Validation — runs on every render, returns a list of human strings.
//  Save is disabled while the list is non-empty.
// ---------------------------------------------------------------------------

function validate(d: Draft): string[] {
  const errs: string[] = [];

  if (d.pieces.length === 0) {
    errs.push("Need at least one piece");
  }
  for (const p of d.pieces) {
    if (!isConnected(p.cells)) {
      errs.push(`Piece "${p.name}" is not connected (cells must share edges)`);
    }
    // No (0,0)-must-be-occupied check — S/F/N/X/Y legitimately have
    // an empty top-left corner.  compileShapes() normalizes on load
    // regardless, so the engine doesn't care where the cells sit.
  }

  const colorsInPlay = new Set(d.seating.turnOrder);
  const anchoredColors = new Set(d.board.anchors.map((a) => a.colorIndex));
  for (const c of colorsInPlay) {
    if (!anchoredColors.has(c)) {
      const name = d.seating.colors.find((cd) => cd.index === c)?.name ?? `colour ${c}`;
      errs.push(`${name} has no starting anchor`);
    }
  }
  for (const a of d.board.anchors) {
    const [x, y] = a.cell;
    if (x < 0 || x >= d.board.width || y < 0 || y >= d.board.height) {
      const name = d.seating.colors.find((cd) => cd.index === a.colorIndex)?.name ?? `colour ${a.colorIndex}`;
      errs.push(`${name}'s anchor is off the board (${x},${y})`);
    }
  }

  for (const c of colorsInPlay) {
    const rot = d.seating.colorRotation[c];
    if (rot === undefined || rot.length === 0) {
      const name = d.seating.colors.find((cd) => cd.index === c)?.name ?? `colour ${c}`;
      errs.push(`${name} has no player rotation`);
    } else {
      for (const p of rot) {
        if (p < 0 || p >= d.seating.playerCount) {
          errs.push(`Rotation for colour ${c} references player ${p + 1}, but only ${d.seating.playerCount} player(s) exist`);
        }
      }
    }
  }

  return errs;
}

// ---------------------------------------------------------------------------
//  Section: Pieces
// ---------------------------------------------------------------------------

/** Mini preview — tiny SVG of a piece's canonical cells. */
function PieceThumb({ cells, hex }: { cells: readonly IntVec2[]; hex: string }) {
  const PX = 8;
  let maxX = 0, maxY = 0;
  for (const [x, y] of cells) { if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  const w = (maxX + 1) * PX, h = (maxY + 1) * PX;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
      {cells.map(([x, y], i) => (
        <rect key={i} x={x * PX} y={y * PX} width={PX} height={PX}
          fill={hex} stroke={theme.cellBorder} strokeWidth={0.5} />
      ))}
    </svg>
  );
}

/** 7×7 click-to-toggle grid for drawing a custom polyomino.
 *  Lives in its own component so toggling a cell doesn't re-render
 *  the whole editor. */
function PieceDrawer({ onSave, onCancel }: {
  onSave: (piece: PieceShape) => void;
  onCancel: () => void;
}) {
  const DIM = 7;
  const PX = 24;
  const [cells, setCells] = useState<Set<string>>(new Set(["0,0"]));
  const [name, setName] = useState("Custom piece");

  function toggle(x: number, y: number) {
    const k = `${x},${y}`;
    setCells((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k); else next.add(k);
      return next;
    });
  }

  // Parse Set<string> back into IntVec2[] and normalize so min=(0,0).
  // noUncheckedIndexedAccess forces explicit indexing — we KNOW the
  // split yields two parts (we built the keys), but tsc doesn't.
  const cellList: IntVec2[] = useMemo(() => {
    const raw: IntVec2[] = Array.from(cells).map((k) => {
      const parts = k.split(",");
      return [Number(parts[0]!), Number(parts[1]!)] as const;
    });
    if (raw.length === 0) return [];
    let minX = Infinity, minY = Infinity;
    for (const [x, y] of raw) { if (x < minX) minX = x; if (y < minY) minY = y; }
    return raw.map(([x, y]) => [x - minX, y - minY] as const);
  }, [cells]);

  const connected = cellList.length > 0 && isConnected(cellList);

  return (
    <div className="piece-drawer">
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Piece name"
      />
      <svg width={DIM * PX} height={DIM * PX}
        style={{ border: `1px solid ${theme.panelBorder}`, display: "block", margin: "8px 0" }}>
        {Array.from({ length: DIM * DIM }).map((_, i) => {
          const x = i % DIM, y = Math.floor(i / DIM);
          const on = cells.has(`${x},${y}`);
          return (
            <rect key={i} x={x * PX} y={y * PX} width={PX} height={PX}
              fill={on ? theme.accent : theme.cellEmpty}
              stroke={theme.cellBorder} strokeWidth={1}
              style={{ cursor: "pointer" }}
              onClick={() => toggle(x, y)} />
          );
        })}
      </svg>
      {!connected && cellList.length > 0 && (
        <div className="editor-warn">⚠ cells are not all connected</div>
      )}
      <div className="editor-row">
        <button
          type="button"
          disabled={!connected}
          onClick={() => onSave({
            // id needs to be unique in the piece set; a timestamp-ish
            // suffix is ugly but collision-free.  The user sees the
            // name, not the id.
            id: `CUST-${Date.now().toString(36)}`,
            name: name.trim() || "Custom piece",
            cells: cellList,
          })}
        >
          Add piece
        </button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function PieceSection({ draft, setDraft }: {
  draft: Draft;
  setDraft: (d: Draft) => void;
}) {
  const [drawing, setDrawing] = useState(false);

  // Map of which standard pieces are present, so the checklist can
  // tick/untick against the known-21 set.
  const presentIds = new Set(draft.pieces.map((p) => p.id));
  const standardIds = new Set(STANDARD_PIECES.map((p) => p.id));
  // Customs are anything in the draft that ISN'T a standard id.
  const customs = draft.pieces.filter((p) => !standardIds.has(p.id));

  function toggleStandard(piece: PieceShape) {
    if (presentIds.has(piece.id)) {
      setDraft({ ...draft, pieces: draft.pieces.filter((p) => p.id !== piece.id) });
    } else {
      setDraft({ ...draft, pieces: [...draft.pieces, piece] });
    }
  }

  function removeCustom(id: string) {
    setDraft({ ...draft, pieces: draft.pieces.filter((p) => p.id !== id) });
  }

  return (
    <details className="editor-section" open>
      <summary>Pieces ({draft.pieces.length})</summary>

      <div className="editor-row">
        <button type="button" onClick={() => setDraft({ ...draft, pieces: [...STANDARD_PIECES] })}>
          Reset to standard 21
        </button>
        <button type="button" onClick={() => setDrawing(true)}>
          + Draw custom piece
        </button>
      </div>

      {drawing && (
        <PieceDrawer
          onSave={(p) => {
            setDraft({ ...draft, pieces: [...draft.pieces, p] });
            setDrawing(false);
          }}
          onCancel={() => setDrawing(false)}
        />
      )}

      <div className="piece-checklist">
        {STANDARD_PIECES.map((p) => {
          const on = presentIds.has(p.id);
          return (
            <label key={p.id} className={`piece-check${on ? " piece-check-on" : ""}`}>
              <input type="checkbox" checked={on} onChange={() => toggleStandard(p)} />
              <PieceThumb cells={p.cells} hex={on ? theme.accent : theme.textMuted} />
              <span>{p.name}</span>
            </label>
          );
        })}
      </div>

      {customs.length > 0 && (
        <>
          <h4>Custom</h4>
          {customs.map((p) => (
            <div key={p.id} className="piece-custom-row">
              <PieceThumb cells={p.cells} hex={theme.accent} />
              <span>{p.name}</span>
              <button type="button" onClick={() => removeCustom(p.id)}>×</button>
            </div>
          ))}
        </>
      )}
    </details>
  );
}

// ---------------------------------------------------------------------------
//  Section: Board + anchor placement
// ---------------------------------------------------------------------------

function BoardSection({ draft, setDraft, pickingAnchor, setPickingAnchor }: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  /** Colour index whose anchor we're currently re-placing, or null. */
  pickingAnchor: number | null;
  setPickingAnchor: (c: number | null) => void;
}) {
  function setDim(key: "width" | "height", v: number) {
    const clamped = Math.max(MIN_BOARD_SIZE, Math.min(MAX_BOARD_SIZE, v));
    setDraft({ ...draft, board: { ...draft.board, [key]: clamped } });
  }

  // Which anchors are now off-board because the user shrank the board.
  // Flagged inline rather than auto-moved — silently shifting an
  // anchor feels worse than asking the user to re-place it.
  const oob = draft.board.anchors.filter((a) => {
    const [x, y] = a.cell;
    return x < 0 || x >= draft.board.width || y < 0 || y >= draft.board.height;
  });

  return (
    <details className="editor-section" open>
      <summary>Board ({draft.board.width}×{draft.board.height})</summary>

      <div className="editor-row">
        <label>
          Width
          <input type="number" min={MIN_BOARD_SIZE} max={MAX_BOARD_SIZE}
            value={draft.board.width}
            onChange={(e) => setDim("width", e.target.valueAsNumber)} />
        </label>
        <label>
          Height
          <input type="number" min={MIN_BOARD_SIZE} max={MAX_BOARD_SIZE}
            value={draft.board.height}
            onChange={(e) => setDim("height", e.target.valueAsNumber)} />
        </label>
      </div>

      {oob.length > 0 && (
        <div className="editor-warn">
          ⚠ {oob.length} anchor{oob.length > 1 ? "s" : ""} off-board — click to re-place below
        </div>
      )}

      <h4>Starting anchors</h4>
      <p className="editor-hint">
        Click a colour's button, then click a cell on the preview board →
      </p>
      <div className="anchor-picker">
        {draft.seating.colors.map((c) => {
          const anchor = draft.board.anchors.find((a) => a.colorIndex === c.index);
          const picking = pickingAnchor === c.index;
          const offBoard = anchor !== undefined && oob.includes(anchor);
          return (
            <button
              key={c.index}
              type="button"
              className={`anchor-btn${picking ? " anchor-btn-picking" : ""}`}
              onClick={() => setPickingAnchor(picking ? null : c.index)}
            >
              <span className="anchor-swatch" style={{ background: c.hex }} />
              {c.name}
              {anchor !== undefined ? (
                <span className={offBoard ? "anchor-coord-bad" : "anchor-coord"}>
                  {" "}@ {anchor.cell[0]},{anchor.cell[1]}
                </span>
              ) : (
                <span className="anchor-coord-bad"> — no anchor</span>
              )}
              {picking && <span> ← click preview</span>}
            </button>
          );
        })}
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
//  Section: Seating — the rotation grid is the heart of this
// ---------------------------------------------------------------------------

/** One chip in a rotation row.  Click to cycle through players. */
function RotationChip({ player, playerCount, onCycle }: {
  player: number;
  playerCount: number;
  onCycle: () => void;
}) {
  return (
    <button type="button" className="rotation-chip" onClick={onCycle}
      title={`Click to cycle (currently Player ${player + 1} of ${playerCount})`}>
      P{player + 1}
    </button>
  );
}

/** One row of the rotation grid — the chip sequence for one colour. */
function RotationRow({ color, rotation, playerCount, onChange }: {
  color: { index: number; name: string; hex: string };
  rotation: number[];
  playerCount: number;
  onChange: (next: number[]) => void;
}) {
  function cycleAt(i: number) {
    const next = [...rotation];
    next[i] = (next[i]! + 1) % playerCount;
    onChange(next);
  }
  return (
    <div className="rotation-row">
      <span className="rotation-color">
        <span className="anchor-swatch" style={{ background: color.hex }} />
        {color.name}
      </span>
      {rotation.map((p, i) => (
        <RotationChip key={i} player={p} playerCount={playerCount}
          onCycle={() => cycleAt(i)} />
      ))}
      <button type="button" className="rotation-add"
        onClick={() => onChange([...rotation, 0])}
        title="Extend rotation — this colour will cycle through more occurrences before repeating">
        +
      </button>
      {rotation.length > 1 && (
        <button type="button" className="rotation-del"
          onClick={() => onChange(rotation.slice(0, -1))}
          title="Shorten rotation">
          ×
        </button>
      )}
    </div>
  );
}

/** Turn-preview strip — derives the first N resolved turns so the
 *  user can eyeball the interleave before saving.  Pure derivation
 *  from the draft, same logic as engine/state.currentPlayer but
 *  stepped forward manually. */
function turnPreview(draft: Draft, n: number): Array<{ color: number; player: number }> {
  const out: Array<{ color: number; player: number }> = [];
  const playCounts = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const color = draft.seating.turnOrder[i % draft.seating.turnOrder.length]!;
    const rot = draft.seating.colorRotation[color] ?? [0];
    const count = playCounts.get(color) ?? 0;
    const player = rot[count % rot.length]!;
    out.push({ color, player });
    playCounts.set(color, count + 1);
  }
  return out;
}

function SeatingSection({ draft, setDraft }: {
  draft: Draft;
  setDraft: (d: Draft) => void;
}) {
  const nColors = draft.seating.colors.length;

  /** Resizing the colour set ripples into turnOrder, colorRotation,
   *  and anchors.  Do it all in one go so the draft never has a
   *  half-updated frame. */
  function setColorCount(n: number) {
    const count = Math.max(MIN_COLORS, Math.min(MAX_COLORS, n));
    const colors = Array.from({ length: count }, (_, i) =>
      draft.seating.colors[i] ?? { ...DEFAULT_COLOR_DEFS[i]! },
    );
    // turnOrder is just 0..count-1 for now (drag-reorder deferred).
    const turnOrder = colors.map((c) => c.index);
    // Extend/truncate colorRotation to match.  New colours get a
    // single-player fixed assignment clamped to playerCount.
    const colorRotation = colors.map((c) =>
      draft.seating.colorRotation[c.index] ??
      [Math.min(c.index, draft.seating.playerCount - 1)],
    );
    // Drop anchors for removed colours.  New colours start anchorless
    // — the validator flags them, the user places them via BoardSection.
    const anchors = draft.board.anchors.filter((a) => a.colorIndex < count);
    setDraft({
      ...draft,
      seating: { ...draft.seating, colors, turnOrder, colorRotation },
      board: { ...draft.board, anchors },
    });
  }

  function setPlayerCount(n: number) {
    const count = Math.max(1, Math.min(MAX_COLORS, n));
    // Clamp every chip in every rotation — a player-count drop
    // shouldn't leave dangling references to P5 when there are 2
    // players.  Clamping (rather than resetting) preserves intent.
    const colorRotation = draft.seating.colorRotation.map((rot) =>
      rot.map((p) => Math.min(p, count - 1)),
    );
    setDraft({
      ...draft,
      seating: { ...draft.seating, playerCount: count, colorRotation },
    });
  }

  function setColorDef(idx: number, patch: Partial<{ name: string; hex: string }>) {
    const colors = draft.seating.colors.map((c) =>
      c.index === idx ? { ...c, ...patch } : c,
    );
    setDraft({ ...draft, seating: { ...draft.seating, colors } });
  }

  function setRotation(colorIdx: number, rot: number[]) {
    const colorRotation = [...draft.seating.colorRotation];
    colorRotation[colorIdx] = rot;
    setDraft({ ...draft, seating: { ...draft.seating, colorRotation } });
  }

  const preview = turnPreview(draft, 8);

  return (
    <details className="editor-section" open>
      <summary>Seating ({nColors} colours, {draft.seating.playerCount} players)</summary>

      <div className="editor-row">
        <label>
          Colours
          <input type="number" min={MIN_COLORS} max={MAX_COLORS}
            value={nColors} onChange={(e) => setColorCount(e.target.valueAsNumber)} />
        </label>
        <label>
          Players
          <input type="number" min={1} max={MAX_COLORS}
            value={draft.seating.playerCount}
            onChange={(e) => setPlayerCount(e.target.valueAsNumber)} />
        </label>
      </div>

      <h4>Colour definitions</h4>
      {draft.seating.colors.map((c) => (
        <div key={c.index} className="editor-row">
          <input type="color" value={c.hex}
            onChange={(e) => setColorDef(c.index, { hex: e.target.value })} />
          <input type="text" value={c.name}
            onChange={(e) => setColorDef(c.index, { name: e.target.value })} />
        </div>
      ))}

      <h4>Player rotation</h4>
      <p className="editor-hint">
        Each row: who plays that colour on its 1st, 2nd, 3rd… turn.
        One chip = fixed owner. Multiple chips = the colour cycles.
      </p>
      {draft.seating.colors.map((c) => (
        <RotationRow
          key={c.index}
          color={c}
          rotation={draft.seating.colorRotation[c.index] ?? [0]}
          playerCount={draft.seating.playerCount}
          onChange={(r) => setRotation(c.index, r)}
        />
      ))}

      <h4>First 8 turns</h4>
      <div className="turn-preview">
        {preview.map((t, i) => {
          const cd = draft.seating.colors.find((c) => c.index === t.color);
          return (
            <span key={i} className="turn-preview-chip">
              <span className="turn-preview-dot"
                style={{ background: cd?.hex ?? theme.cellUnknown }} />
              P{t.player + 1}
            </span>
          );
        })}
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
//  Section: Rules
// ---------------------------------------------------------------------------

function RulesSection({ draft, setDraft }: {
  draft: Draft;
  setDraft: (d: Draft) => void;
}) {
  function setRule(i: number, patch: Partial<AdjacencyRule>) {
    const rules = draft.rules.map((r, j) => (j === i ? { ...r, ...patch } : r));
    setDraft({ ...draft, rules });
  }
  function removeRule(i: number) {
    setDraft({ ...draft, rules: draft.rules.filter((_, j) => j !== i) });
  }
  function addRule() {
    setDraft({ ...draft, rules: [...draft.rules, { scope: "same-color" }] });
  }

  // `required`/`forbidden` are optional — the <select> shows "—" for
  // undefined and we strip back to undefined on that choice.
  const contactOpt = (v: ContactKind | undefined) => v ?? "";
  const parseContact = (v: string): ContactKind | undefined =>
    v === "" ? undefined : (v as ContactKind);

  return (
    <details className="editor-section">
      <summary>Rules ({draft.rules.length})</summary>
      <p className="editor-hint">
        Standard Blokus is one rule: same-colour, corner required, edge forbidden.
      </p>
      {draft.rules.map((r, i) => (
        <div key={i} className="rule-row">
          <select value={r.scope}
            onChange={(e) => setRule(i, { scope: e.target.value as AdjacencyRule["scope"] })}>
            <option value="same-color">same colour</option>
            <option value="other-color">other colour</option>
          </select>
          <label>
            req:
            <select value={contactOpt(r.required)}
              onChange={(e) => setRule(i, { required: parseContact(e.target.value) })}>
              <option value="">—</option>
              <option value="corner">corner</option>
              <option value="edge">edge</option>
            </select>
          </label>
          <label>
            forbid:
            <select value={contactOpt(r.forbidden)}
              onChange={(e) => setRule(i, { forbidden: parseContact(e.target.value) })}>
              <option value="">—</option>
              <option value="corner">corner</option>
              <option value="edge">edge</option>
            </select>
          </label>
          <button type="button" onClick={() => removeRule(i)}>×</button>
        </div>
      ))}
      <button type="button" onClick={addRule}>+ Add rule</button>
    </details>
  );
}

// ---------------------------------------------------------------------------
//  Preview board — simplified Board.tsx that reads from the draft
//  instead of the store, and accepts clicks for anchor placement.
// ---------------------------------------------------------------------------

function PreviewBoard({ draft, pickingAnchor, onPickCell }: {
  draft: Draft;
  pickingAnchor: number | null;
  onPickCell: (cell: IntVec2) => void;
}) {
  // Scale cells down for large boards so the preview stays on screen.
  // 16px at 20×20 is 320px square — comfortable.
  const PX = Math.min(16, Math.floor(360 / Math.max(draft.board.width, draft.board.height)));
  const w = draft.board.width * PX;
  const h = draft.board.height * PX;

  const colorHex = new Map(draft.seating.colors.map((c) => [c.index, c.hex]));

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}
      style={{ border: `1px solid ${theme.panelBorder}`, cursor: pickingAnchor !== null ? "crosshair" : "default" }}>
      {/* grid */}
      {Array.from({ length: draft.board.width * draft.board.height }).map((_, i) => {
        const x = i % draft.board.width;
        const y = Math.floor(i / draft.board.width);
        return (
          <rect key={i} x={x * PX} y={y * PX} width={PX} height={PX}
            fill={theme.cellEmpty} stroke={theme.cellBorder} strokeWidth={0.5}
            onClick={pickingAnchor !== null ? () => onPickCell([x, y]) : undefined} />
        );
      })}
      {/* anchor dots */}
      {draft.board.anchors.map((a) => {
        const [x, y] = a.cell;
        // Off-board anchors get drawn clamped to the nearest edge with
        // a warning stroke so the user can see what needs re-placing.
        const cx = Math.max(0, Math.min(draft.board.width - 1, x));
        const cy = Math.max(0, Math.min(draft.board.height - 1, y));
        const off = cx !== x || cy !== y;
        return (
          <circle key={a.colorIndex}
            cx={cx * PX + PX / 2} cy={cy * PX + PX / 2} r={PX * 0.3}
            fill={colorHex.get(a.colorIndex) ?? theme.cellUnknown}
            stroke={off ? theme.conflict : "none"} strokeWidth={2} />
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------------------
//  Page
// ---------------------------------------------------------------------------

export function VariantEditorPage() {
  const navigate = useNavigate();
  const { variantId } = useParams<{ variantId: string }>();

  const customVariants = useGameStore((s) => s.customVariants);
  const saveCustomVariant = useGameStore((s) => s.saveCustomVariant);
  const loadGameRecord = useGameStore((s) => s.loadGameRecord);

  // Seed the draft.  If editing an existing custom, deep-clone it so
  // edits don't leak back into localStorage until Save.  Otherwise
  // start from CLASSIC() — it's the fullest preset and subtractive
  // editing (untick pieces, shrink board) is easier than additive.
  const [draft, setDraft] = useState<Draft>(() => {
    const existing = variantId !== undefined
      ? customVariants.find((cv) => cv.id === variantId)?.record
      : undefined;
    const base = existing ?? CLASSIC();
    // structuredClone is ES2022, in our browserslist.  Poor man's
    // deep copy would be JSON round-trip but that loses `readonly`
    // tuple types — doesn't matter here since Draft = GameRecord
    // and GameRecord is plain data.
    return structuredClone(base);
  });

  const [title, setTitle] = useState<string>(
    variantId !== undefined
      ? customVariants.find((cv) => cv.id === variantId)?.name ?? "Custom variant"
      : "Custom variant",
  );

  const [pickingAnchor, setPickingAnchor] = useState<number | null>(null);

  const errors = useMemo(() => validate(draft), [draft]);
  const canSave = errors.length === 0 && title.trim().length > 0;

  function placeAnchor(cell: IntVec2) {
    if (pickingAnchor === null) return;
    const anchors: Anchor[] = draft.board.anchors.filter((a) => a.colorIndex !== pickingAnchor);
    anchors.push({ colorIndex: pickingAnchor, cell, mode: "cover" });
    setDraft({ ...draft, board: { ...draft.board, anchors } });
    setPickingAnchor(null);
  }

  function doSave(andPlay: boolean) {
    if (!canSave) return;
    const record: GameRecord = {
      ...draft,
      meta: { title: title.trim(), createdAt: new Date().toISOString() },
      moves: [],
      result: "in-progress",
    };
    saveCustomVariant(title.trim(), record);
    if (andPlay) {
      loadGameRecord(record);
      navigate("/");
    } else {
      navigate("/variants");
    }
  }

  return (
    <div className="editor-page">
      <header className="page-header">
        <h1>Variant editor</h1>
        <button type="button" onClick={() => navigate("/variants")}>← Back</button>
      </header>

      <div className="editor-layout">
        {/* --- left column: sections --- */}
        <div className="editor-sections">
          <div className="editor-row">
            <input
              type="text"
              className="editor-title"
              placeholder="Variant name"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <PieceSection draft={draft} setDraft={setDraft} />
          <BoardSection
            draft={draft} setDraft={setDraft}
            pickingAnchor={pickingAnchor} setPickingAnchor={setPickingAnchor}
          />
          <SeatingSection draft={draft} setDraft={setDraft} />
          <RulesSection draft={draft} setDraft={setDraft} />

          <div className="editor-footer">
            {errors.length > 0 && (
              <ul className="editor-errors">
                {errors.map((e, i) => <li key={i}>⚠ {e}</li>)}
              </ul>
            )}
            <div className="editor-row">
              <button type="button" disabled={!canSave} onClick={() => doSave(false)}>
                Save
              </button>
              <button type="button" disabled={!canSave} onClick={() => doSave(true)}>
                Save &amp; Play
              </button>
            </div>
          </div>
        </div>

        {/* --- right column: live preview --- */}
        <div className="editor-preview">
          <h3>Preview</h3>
          <PreviewBoard
            draft={draft}
            pickingAnchor={pickingAnchor}
            onPickCell={placeAnchor}
          />
          {pickingAnchor !== null && (
            <p className="editor-hint">
              Click a cell to place{" "}
              {draft.seating.colors.find((c) => c.index === pickingAnchor)?.name ?? "anchor"}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
