/**
 * Ruleset editor — build a custom set of pieces.
 *
 * Layout: piece list on the left, editor form + live preview on the
 * right.  The preview is a 7×7 flat board with the active piece in
 * the centre and its legal moves highlighted — same visual language
 * as the in-game green dots.
 *
 * Pieces are defined by MovementAtoms (slide / leap primitives) which
 * compose into arbitrary movement patterns.  A queen is one slide
 * atom with eight vectors; an archbishop is two leap atoms (bishop
 * slides + knight hops).
 *
 * The "value" field drives material evaluation / bot weighting.
 * Optional — the server defaults customs to 6 if omitted.
 *
 * Validation is enforced on save: at least one royal piece, unique
 * IDs, non-empty list.  Same rules the backend checks, caught early
 * here so you don't get a 422 surprise on submit.
 */

import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import * as api from "../api/client";
import { RuleSet } from "../engine/rules";
import { emptyState } from "../engine/state";
import { FlatTopology } from "../engine/topology";
import { Color, sqKey } from "../engine/types";
import type { MovementAtom, MovementCondition, PieceDefinition, Placement } from "../schemas";

// ---------------------------------------------------------------------------
//  Atom defaults — what gets added when you click "+ Slide" / "+ Leap"
// ---------------------------------------------------------------------------

const blankSlide = (): MovementAtom => ({
  kind: "slide",
  vectors: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  can: ["move", "capture"],
});

const blankLeap = (): MovementAtom => ({
  kind: "leap",
  vectors: [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]],
  can: ["move", "capture"],
});

/** One new piece — king-like leaper, not royal, so it doesn't clash
 *  with validation's "at least one royal" check if this is the only
 *  piece you've added so far. */
const blankPiece = (id: string): PieceDefinition => ({
  id,
  name: "New Piece",
  glyphs: { white: "◇", black: "◆" },
  orientation: "none",
  isRoyal: false,
  value: 3,
  movement: [blankLeap()],
});

/** Piece IDs the engine's `standard_start_position()` hardcodes. If
 *  a ruleset's pieces don't cover all six, it can't use the default
 *  starting layout — the user has to draw one. */
const STANDARD_IDS = ["P", "R", "N", "B", "Q", "K"];

/** Starting-layout editor state. null = "no custom layout, use standard". */
interface StartCfg {
  n: number;
  m: number;
  placements: Placement[];
}

// ---------------------------------------------------------------------------
//  Editor
// ---------------------------------------------------------------------------

export function RulesetEditorPage() {
  const { rulesetId } = useParams<{ rulesetId: string }>();
  const navigate = useNavigate();
  const isNew = rulesetId === "new";

  const [name, setName] = useState(isNew ? "My Ruleset" : "");
  const [pieces, setPieces] = useState<PieceDefinition[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [startCfg, setStartCfg] = useState<StartCfg | null>(null);

  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // --- load -----------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    const seed = async () => {
      if (isNew) {
        // Seed with the standard six so you're tweaking, not building
        // from a blank slate.  Drop any you don't want.
        const std = await api.getStandardPieces();
        if (cancelled) return;
        setPieces(std.pieces);
        setSelectedIdx(0);
      } else {
        const rs = await api.getRuleset(rulesetId!);
        if (cancelled) return;
        setName(rs.name);
        setPieces(rs.pieces);
        setSelectedIdx(rs.pieces.length > 0 ? 0 : null);
        if (rs.start && rs.start_n != null && rs.start_m != null) {
          setStartCfg({ n: rs.start_n, m: rs.start_m, placements: rs.start.placements });
        }
      }
    };
    seed()
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [rulesetId, isNew]);

  // --- validation -----------------------------------------------------------
  const validationError = useMemo<string | null>(() => {
    if (pieces.length === 0) return "At least one piece is required";
    const ids = pieces.map((p) => p.id);
    if (ids.some((id) => !id.trim())) return "Every piece needs an ID";
    const idSet = new Set(ids);
    if (idSet.size !== ids.length) return "Piece IDs must be unique";
    if (!pieces.some((p) => p.isRoyal)) return "At least one piece must be royal";
    // No layout → must be playable with the standard start position,
    // which hardcodes P/R/N/B/Q/K.
    if (startCfg === null) {
      const missing = STANDARD_IDS.filter((id) => !idSet.has(id));
      if (missing.length > 0) {
        return `Provide a starting layout (missing standard IDs: ${missing.join(", ")})`;
      }
    } else {
      // Layout → every placed piece must exist in the set. Catches
      // the "deleted a piece but forgot to clear it from the board" case.
      const orphans = [...new Set(
        startCfg.placements.map((p) => p.pieceTypeId).filter((id) => !idSet.has(id)),
      )];
      if (orphans.length > 0) {
        return `Layout references removed piece${orphans.length > 1 ? "s" : ""}: ${orphans.join(", ")}`;
      }
    }
    return null;
  }, [pieces, startCfg]);

  // --- save -----------------------------------------------------------------
  const onSave = async () => {
    if (validationError) return;
    setSaving(true);
    setError(null);
    const body: api.RulesetBody = {
      name,
      pieces,
      start: startCfg ? { turn: "white", placements: startCfg.placements } : null,
      start_n: startCfg?.n ?? null,
      start_m: startCfg?.m ?? null,
    };
    try {
      if (isNew) {
        const created = await api.createRuleset(body);
        navigate(`/rulesets/${created.id}`, { replace: true });
      } else {
        await api.updateRuleset(rulesetId!, body);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // --- piece list ops -------------------------------------------------------
  const addPiece = () => {
    // Pick an unused single-letter ID — a..z, then A..Z, then give up
    // and let the user type something.  ID field is editable anyway.
    const used = new Set(pieces.map((p) => p.id));
    let id = "X";
    for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") {
      if (!used.has(c)) { id = c; break; }
    }
    const next = [...pieces, blankPiece(id)];
    setPieces(next);
    setSelectedIdx(next.length - 1);
  };

  const deletePiece = (idx: number) => {
    const next = pieces.filter((_, i) => i !== idx);
    setPieces(next);
    if (selectedIdx === idx) setSelectedIdx(next.length > 0 ? 0 : null);
    else if (selectedIdx !== null && selectedIdx > idx) setSelectedIdx(selectedIdx - 1);
  };

  const updatePiece = (idx: number, patch: Partial<PieceDefinition>) => {
    setPieces(pieces.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const selected = selectedIdx !== null ? pieces[selectedIdx] : undefined;

  return (
    <div className="page-editor">
      <header className="lobby-header">
        <div className="editor-title">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ruleset name"
            className="editor-name-input"
          />
        </div>
        <div className="lobby-user">
          <Link to="/rulesets">← Rulesets</Link>
          <button onClick={onSave} disabled={saving || !!validationError || loading}>
            {saving ? "Saving…" : isNew ? "Create" : "Save"}
          </button>
        </div>
      </header>

      {error && <div className="lobby-error">{error}</div>}
      {validationError && <div className="editor-warn">{validationError}</div>}

      {loading ? (
        <div className="lobby-empty">Loading…</div>
      ) : (
        <div className="editor-body">
          {/* -------- Piece list -------- */}
          <aside className="editor-piece-list">
            <div className="movelog-header">Pieces</div>
            {pieces.map((p, i) => (
              <div
                key={i}
                className={"editor-piece-row" + (i === selectedIdx ? " active" : "")}
                onClick={() => setSelectedIdx(i)}
              >
                <span className="editor-piece-glyph">{p.glyphs.white}</span>
                <span className="editor-piece-name">
                  {p.name}
                  <span className="editor-piece-id"> [{p.id}]</span>
                  {p.isRoyal && <span className="editor-royal" title="Royal">♔</span>}
                </span>
                <button
                  className="lobby-btn lobby-del"
                  onClick={(e) => { e.stopPropagation(); deletePiece(i); }}
                  title="Delete piece"
                >
                  ✕
                </button>
              </div>
            ))}
            <button className="editor-add-piece" onClick={addPiece}>
              + Add piece
            </button>
          </aside>

          {/* -------- Piece editor + preview -------- */}
          {selected && selectedIdx !== null && (
            <div className="editor-main">
              <PieceEditor
                piece={selected}
                onChange={(patch) => updatePiece(selectedIdx, patch)}
              />
              <MovePreview piece={selected} allPieces={pieces} />
            </div>
          )}
        </div>
      )}

      {/* -------- Starting layout -------- */}
      {!loading && (
        <StartLayoutEditor
          pieces={pieces}
          startCfg={startCfg}
          onChange={setStartCfg}
        />
      )}
    </div>
  );
}

// ===========================================================================
//  PieceEditor — form for one PieceDefinition
// ===========================================================================

interface PieceEditorProps {
  piece: PieceDefinition;
  onChange: (patch: Partial<PieceDefinition>) => void;
}

function PieceEditor({ piece, onChange }: PieceEditorProps) {
  const updateAtom = (idx: number, patch: Partial<MovementAtom>) => {
    const next = piece.movement.map((a, i) => (i === idx ? { ...a, ...patch } : a));
    onChange({ movement: next });
  };

  const deleteAtom = (idx: number) => {
    onChange({ movement: piece.movement.filter((_, i) => i !== idx) });
  };

  const addAtom = (kind: "slide" | "leap") => {
    const atom = kind === "slide" ? blankSlide() : blankLeap();
    onChange({ movement: [...piece.movement, atom] });
  };

  return (
    <div className="editor-form">
      <div className="editor-form-grid">
        <label>
          ID
          <input
            type="text"
            value={piece.id}
            maxLength={4}
            onChange={(e) => onChange({ id: e.target.value })}
          />
        </label>
        <label>
          Name
          <input
            type="text"
            value={piece.name}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </label>
        <label>
          White glyph
          <input
            type="text"
            value={piece.glyphs.white}
            onChange={(e) => onChange({ glyphs: { ...piece.glyphs, white: e.target.value } })}
          />
        </label>
        <label>
          Black glyph
          <input
            type="text"
            value={piece.glyphs.black}
            onChange={(e) => onChange({ glyphs: { ...piece.glyphs, black: e.target.value } })}
          />
        </label>
        <label>
          Value
          <input
            type="number"
            min={0}
            value={piece.value ?? ""}
            placeholder="(auto)"
            onChange={(e) => onChange({
              value: e.target.value === "" ? undefined : e.target.valueAsNumber,
            })}
          />
        </label>
        <label>
          Orientation
          <select
            value={piece.orientation}
            onChange={(e) => onChange({ orientation: e.target.value as "none" | "forward" })}
          >
            <option value="none">None (colour-symmetric)</option>
            <option value="forward">Forward (pawn-like)</option>
          </select>
        </label>
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={piece.isRoyal}
          onChange={(e) => onChange({ isRoyal: e.target.checked })}
        />
        Royal (capturing this piece wins)
      </label>

      <div className="movelog-header" style={{ marginTop: 12 }}>
        Movement Atoms
      </div>
      {piece.movement.map((atom, i) => (
        <AtomEditor
          key={i}
          atom={atom}
          onChange={(patch) => updateAtom(i, patch)}
          onDelete={() => deleteAtom(i)}
        />
      ))}
      <div className="editor-atom-add">
        <button onClick={() => addAtom("slide")}>+ Slide</button>
        <button onClick={() => addAtom("leap")}>+ Leap</button>
      </div>
    </div>
  );
}

// ===========================================================================
//  AtomEditor — one MovementAtom
// ===========================================================================

interface AtomEditorProps {
  atom: MovementAtom;
  onChange: (patch: Partial<MovementAtom>) => void;
  onDelete: () => void;
}

type IntVec2 = [number, number];

/** Parse "(1,0) (-1,0) (0,1)" → [[1,0],[-1,0],[0,1]].  Forgiving —
 *  accepts commas-or-spaces between pairs, optional parens. */
function parseVectors(s: string): IntVec2[] | null {
  const pairs = s.match(/-?\d+\s*,\s*-?\d+/g);
  if (!pairs) return null;
  const out: IntVec2[] = [];
  for (const p of pairs) {
    const [a, b] = p.split(",").map((x) => parseInt(x.trim(), 10));
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    out.push([a!, b!]);
  }
  return out;
}

function formatVectors(vs: readonly (readonly [number, number])[]): string {
  return vs.map(([a, b]) => `(${a},${b})`).join(" ");
}

function AtomEditor({ atom, onChange, onDelete }: AtomEditorProps) {
  // Local text state for the vectors input — we only push to the
  // parent when the parsed value is valid, so half-typed "(1," doesn't
  // wipe your atom.  Re-sync on external change (piece switch).
  const [vecText, setVecText] = useState(() => formatVectors(atom.vectors));
  useEffect(() => { setVecText(formatVectors(atom.vectors)); }, [atom.vectors]);

  const [reqText, setReqText] = useState(() =>
    atom.requiresEmpty ? formatVectors(atom.requiresEmpty) : "",
  );
  useEffect(() => {
    setReqText(atom.requiresEmpty ? formatVectors(atom.requiresEmpty) : "");
  }, [atom.requiresEmpty]);

  const onVecBlur = () => {
    const parsed = parseVectors(vecText);
    if (parsed) onChange({ vectors: parsed });
    else setVecText(formatVectors(atom.vectors)); // revert
  };

  const onReqBlur = () => {
    if (reqText.trim() === "") { onChange({ requiresEmpty: undefined }); return; }
    const parsed = parseVectors(reqText);
    if (parsed) onChange({ requiresEmpty: parsed });
    else setReqText(atom.requiresEmpty ? formatVectors(atom.requiresEmpty) : "");
  };

  const setCondition = (c: MovementCondition | undefined) => {
    onChange({ if: c });
  };

  return (
    <div className="editor-atom">
      <div className="editor-atom-head">
        <select
          value={atom.kind}
          onChange={(e) => onChange({ kind: e.target.value as "slide" | "leap" })}
        >
          <option value="slide">Slide</option>
          <option value="leap">Leap</option>
        </select>
        <button className="lobby-btn lobby-del" onClick={onDelete} title="Delete atom">
          ✕
        </button>
      </div>

      <label>
        Vectors
        <input
          type="text"
          value={vecText}
          onChange={(e) => setVecText(e.target.value)}
          onBlur={onVecBlur}
          placeholder="(1,0) (-1,0) (0,1) (0,-1)"
        />
      </label>

      {atom.kind === "slide" && (
        <label>
          Range
          <input
            type="number"
            min={1}
            value={atom.range ?? ""}
            placeholder="(unlimited)"
            onChange={(e) => onChange({
              range: e.target.value === "" ? undefined : e.target.valueAsNumber,
            })}
          />
        </label>
      )}

      <div className="editor-atom-caps">
        <label className="check">
          <input
            type="checkbox"
            checked={atom.can.includes("move")}
            onChange={(e) => {
              const s = new Set(atom.can);
              e.target.checked ? s.add("move") : s.delete("move");
              onChange({ can: [...s] as MovementAtom["can"] });
            }}
          />
          move (to empty)
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={atom.can.includes("capture")}
            onChange={(e) => {
              const s = new Set(atom.can);
              e.target.checked ? s.add("capture") : s.delete("capture");
              onChange({ can: [...s] as MovementAtom["can"] });
            }}
          />
          capture
        </label>
      </div>

      <label>
        Condition
        <select
          value={atom.if?.type ?? ""}
          onChange={(e) => {
            const t = e.target.value;
            if (t === "") setCondition(undefined);
            else if (t === "initialPosition") setCondition({ type: "initialPosition" });
            else if (t === "rank") setCondition({ type: "rank", value: 0 });
          }}
        >
          <option value="">Always</option>
          <option value="initialPosition">Only from initial position</option>
          <option value="rank">Only from specific rank</option>
        </select>
        {atom.if?.type === "rank" && (
          <input
            type="number"
            min={0}
            value={atom.if.value}
            onChange={(e) => setCondition({ type: "rank", value: e.target.valueAsNumber || 0 })}
            style={{ marginLeft: 8, width: 60 }}
          />
        )}
      </label>

      <label>
        Requires empty (offsets)
        <input
          type="text"
          value={reqText}
          onChange={(e) => setReqText(e.target.value)}
          onBlur={onReqBlur}
          placeholder="(optional — e.g. (0,1) for pawn double-push)"
        />
      </label>
    </div>
  );
}

// ===========================================================================
//  MovePreview — tiny flat board showing where the piece can move
// ===========================================================================

interface MovePreviewProps {
  piece: PieceDefinition;
  allPieces: PieceDefinition[];
}

function MovePreview({ piece, allPieces }: MovePreviewProps) {
  // 7×7 flat board, piece in the centre (3,3).  Big enough to show a
  // knight's full pattern and a 3-step slide; small enough to fit in
  // a sidebar without scrolling.
  const N = 7;
  const centre = useMemo(() => [Math.floor(N / 2), Math.floor(N / 2)] as const, []);

  const highlights = useMemo(() => {
    // Build a one-piece state and ask the ruleset what's legal.
    // Using the full ruleset (not just this piece) so royal-check
    // filtering works correctly if this IS the royal piece.
    try {
      const topo = new FlatTopology(N, N);
      const rules = new RuleSet(allPieces);
      const base = emptyState(topo);
      const pieces = new Map(base.pieces);
      pieces.set(sqKey(centre), {
        typeId: piece.id,
        color: Color.WHITE,
        facing: [0, 1],
        hasMoved: false,
      });
      const state = { ...base, pieces, turn: Color.WHITE };
      const moves = rules.movesFrom(state, centre);
      return new Set(moves.map((m) => sqKey(m.destination)));
    } catch {
      // A half-typed piece definition can throw (empty vectors etc).
      // Just show no highlights.
      return new Set<string>();
    }
  }, [piece, allPieces, centre]);

  const squares: JSX.Element[] = [];
  for (let r = N - 1; r >= 0; r--) {
    for (let f = 0; f < N; f++) {
      const k = `${f},${r}`;
      const isCentre = f === centre[0] && r === centre[1];
      const isHighlighted = highlights.has(k);
      const isDark = (f + r) % 2 === 0;
      squares.push(
        <div
          key={k}
          className={
            "preview-sq" +
            (isDark ? " dark" : " light") +
            (isHighlighted ? " highlight" : "") +
            (isCentre ? " centre" : "")
          }
        >
          {isCentre && piece.glyphs.white}
        </div>,
      );
    }
  }

  return (
    <div className="editor-preview">
      <div className="movelog-header">Preview (on empty 7×7 flat board)</div>
      <div className="preview-grid" style={{ gridTemplateColumns: `repeat(${N}, 1fr)` }}>
        {squares}
      </div>
      <div className="preview-note">
        {highlights.size} reachable square{highlights.size === 1 ? "" : "s"}
      </div>
    </div>
  );
}

// ===========================================================================
//  StartLayoutEditor — place pieces on an n×m grid
// ===========================================================================
//
//  Palette-plus-click: click a chip (piece×colour) to arm it, click a
//  square to place. Click an occupied square with nothing armed →
//  remove. Same pattern as most board editors.
//
//  "Mirror white → black" is a courtesy: for every white piece at
//  (f, r), drop an identical black piece at (f, m−1−r). Saves you
//  clicking out both armies when the layout is symmetric (which it
//  almost always is).
//
//  Board ranks are drawn top-down (rank m−1 at the top) to match the
//  in-game orientation and MovePreview. Changing n/m discards any
//  placements now off-board rather than silently clipping them.

interface StartLayoutEditorProps {
  pieces: PieceDefinition[];
  startCfg: StartCfg | null;
  onChange: (cfg: StartCfg | null) => void;
}

type Armed = { pieceTypeId: string; color: "white" | "black" } | null;

function StartLayoutEditor({ pieces, startCfg, onChange }: StartLayoutEditorProps) {
  const [armed, setArmed] = useState<Armed>(null);

  // Glyph lookup — by piece id, falling back to the id itself if a
  // placement references a since-deleted piece (validationError will
  // catch that; we just want something to render).
  const glyphFor = (id: string, color: "white" | "black") =>
    pieces.find((p) => p.id === id)?.glyphs[color] ?? id;

  if (startCfg === null) {
    return (
      <section className="editor-layout">
        <div className="editor-layout-head">
          <div className="movelog-header">Starting layout</div>
          <button onClick={() => onChange({ n: 8, m: 8, placements: [] })}>
            + Design a layout
          </button>
        </div>
        <div className="preview-note">
          No custom layout — games will use the standard position. Requires
          pieces with IDs P, R, N, B, Q, K.
        </div>
      </section>
    );
  }

  const { n, m, placements } = startCfg;

  // Placement index for O(1) square lookup.
  const byKey = new Map<string, Placement>();
  for (const pl of placements) byKey.set(`${pl.square[0]},${pl.square[1]}`, pl);

  const resize = (patch: Partial<Pick<StartCfg, "n" | "m">>) => {
    const nn = patch.n ?? n;
    const nm = patch.m ?? m;
    // Discard off-board placements rather than letting them lurk —
    // they'd trip server-side validation on save and you can't see
    // them to delete them.
    const kept = placements.filter(
      (pl) => pl.square[0] < nn && pl.square[1] < nm,
    );
    onChange({ n: nn, m: nm, placements: kept });
  };

  const onSquareClick = (f: number, r: number) => {
    const key = `${f},${r}`;
    const existing = byKey.get(key);
    if (armed) {
      // Place — replaces whatever was there.
      const next = placements.filter((pl) => `${pl.square[0]},${pl.square[1]}` !== key);
      next.push({ square: [f, r], pieceTypeId: armed.pieceTypeId, color: armed.color });
      onChange({ ...startCfg, placements: next });
    } else if (existing) {
      // Nothing armed + occupied → remove.
      onChange({
        ...startCfg,
        placements: placements.filter((pl) => `${pl.square[0]},${pl.square[1]}` !== key),
      });
    }
    // Nothing armed + empty → noop.
  };

  const mirrorWhiteToBlack = () => {
    const whites = placements.filter((pl) => pl.color === "white");
    const mirrored: Placement[] = whites.map((pl) => ({
      square: [pl.square[0], m - 1 - pl.square[1]],
      pieceTypeId: pl.pieceTypeId,
      color: "black",
    }));
    // Replace all black placements with the mirrored set; leave whites
    // untouched. Squares where a mirrored black would collide with an
    // existing white are dropped — a 3-rank board where white's pawns
    // are on rank 1 would mirror onto rank 1 too, which makes no sense.
    const whiteKeys = new Set(whites.map((pl) => `${pl.square[0]},${pl.square[1]}`));
    const safeMirrored = mirrored.filter(
      (pl) => !whiteKeys.has(`${pl.square[0]},${pl.square[1]}`),
    );
    onChange({ ...startCfg, placements: [...whites, ...safeMirrored] });
  };

  const squares: JSX.Element[] = [];
  for (let r = m - 1; r >= 0; r--) {
    for (let f = 0; f < n; f++) {
      const key = `${f},${r}`;
      const pl = byKey.get(key);
      const isDark = (f + r) % 2 === 0;
      squares.push(
        <div
          key={key}
          className={
            "preview-sq layout-sq" +
            (isDark ? " dark" : " light") +
            (armed ? " armed" : "") +
            (pl ? " occupied" : "")
          }
          onClick={() => onSquareClick(f, r)}
        >
          {pl && (
            <span className={`layout-glyph layout-${pl.color}`}>
              {glyphFor(pl.pieceTypeId, pl.color)}
            </span>
          )}
        </div>,
      );
    }
  }

  return (
    <section className="editor-layout">
      <div className="editor-layout-head">
        <div className="movelog-header">Starting layout</div>
        <div className="editor-layout-actions">
          <button onClick={mirrorWhiteToBlack} title="Copy white's layout to black, mirrored">
            Mirror white → black
          </button>
          <button onClick={() => onChange({ ...startCfg, placements: [] })}>
            Clear board
          </button>
          <button
            className="lobby-btn lobby-del"
            onClick={() => { setArmed(null); onChange(null); }}
            title="Revert to standard position"
          >
            Discard layout
          </button>
        </div>
      </div>

      <div className="editor-layout-body">
        {/* Palette */}
        <div className="layout-palette">
          <label>
            Files
            <input
              type="number"
              min={2}
              max={16}
              value={n}
              onChange={(e) => resize({ n: Math.max(2, Math.min(16, e.target.valueAsNumber || 2)) })}
            />
          </label>
          <label>
            Ranks
            <input
              type="number"
              min={2}
              max={16}
              value={m}
              onChange={(e) => resize({ m: Math.max(2, Math.min(16, e.target.valueAsNumber || 2)) })}
            />
          </label>

          <div className="preview-note" style={{ margin: "8px 0 4px" }}>
            Click a piece, then click squares to place. Click a placed piece
            with nothing selected to remove it.
          </div>

          {(["white", "black"] as const).map((color) => (
            <div key={color} className="palette-row">
              {pieces.map((p) => {
                const isArmed = armed?.pieceTypeId === p.id && armed.color === color;
                return (
                  <button
                    key={`${color}-${p.id}`}
                    type="button"
                    className={"palette-chip" + (isArmed ? " armed" : "")}
                    onClick={() => setArmed(isArmed ? null : { pieceTypeId: p.id, color })}
                    title={`${p.name} (${color})`}
                  >
                    {p.glyphs[color]}
                  </button>
                );
              })}
            </div>
          ))}

          <div className="preview-note">
            {placements.length} piece{placements.length === 1 ? "" : "s"} placed
            {placements.length > 0 &&
              ` (${placements.filter((p) => p.color === "white").length} white, ` +
              `${placements.filter((p) => p.color === "black").length} black)`}
          </div>
        </div>

        {/* Board grid */}
        <div
          className="preview-grid layout-grid"
          style={{ gridTemplateColumns: `repeat(${n}, 1fr)` }}
        >
          {squares}
        </div>
      </div>
    </section>
  );
}
