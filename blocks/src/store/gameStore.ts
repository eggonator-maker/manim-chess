/**
 * Single Zustand store — engine state, selection FSM, persistence.
 *
 * Local-only for now.  When the server phase lands, add `gameId`,
 * `seats`, `isSyncing` fields and branch `clickCell` on gameId the
 * way chess's store does — but the selection FSM itself is unchanged,
 * it just gates commit on "is it my seat's turn".
 *
 * Selection FSM (three-phase, Blokus-specific):
 *
 *   idle
 *     │ click tray piece P
 *     ▼
 *   selected(P, orient=0)
 *     │ R / Shift+R / F         → cycle orient, stay selected
 *     │ hover cell C            → recompute hoverLegality, stay selected
 *     │ click legal cell        → place, auto-advance, → idle
 *     │ click illegal cell      → no-op (ghost is already red)
 *     │ click same tray piece   → idle (deselect)
 *     │ click other tray piece  → selected(P', orient=0)
 *     │ Esc                     → idle
 *
 * `clickCell` is the single commit point.  Everything else is
 * preview.
 */

import { create } from "zustand";
import type { RuleSet, LegalityResult } from "../engine/rules";
import { score } from "../engine/scoring";
import {
  encodePass,
  encodePlacement,
  exportGameRecord,
  loadGameRecord,
  type LoadedGame,
} from "../engine/serialization";
import {
  advanceTurn,
  applyPlacement,
  currentColor,
  currentPlayer,
  isFirstMove,
  isGameOver,
  passColor,
  rewindTurnTo,
  undoPlacement,
  unpassColor,
  type GameState,
} from "../engine/state";
import {
  translate,
  type CandidatePlacement,
  type Cell,
  type ColorIndex,
  type CompiledShape,
  type PieceId,
  type PlayedTurn,
} from "../engine/types";
import { DEFAULT_VARIANT, VARIANTS } from "../presets";
import type { GameRecord, SeatDefinition } from "../schemas";
import {
  newVariantId,
  readCustomVariants,
  writeCustomVariants,
  type CustomVariant,
} from "./customVariants";

// ---------------------------------------------------------------------------
//  Store shape
// ---------------------------------------------------------------------------

interface GameStore {
  // --- config (immutable per game, rebuilt on newGame/loadGameRecord) ---
  record: GameRecord;
  shapes: Map<PieceId, CompiledShape>;
  ruleset: RuleSet;
  seating: SeatDefinition;

  // --- engine state ---
  gameState: GameState;
  moveLog: PlayedTurn[];
  /** Cached from score() so ScorePanel doesn't recompute per render. */
  scores: Map<ColorIndex, number>;
  gameOver: boolean;

  // --- selection FSM (UI-only, never serialized) ---
  selectedPiece: PieceId | null;
  /** Index into the selected shape's orientations[].  Clamped to
   *  [0, orientations.length) — `rotate()` wraps it. */
  orientation: number;
  hoverCell: Cell | null;
  /** Null when nothing selected or nothing hovered.  Carries the
   *  full result including conflicts[] for board highlighting. */
  hoverLegality: LegalityResult | null;

  // --- UI toggles ---
  showMoveLog: boolean;

  // --- persistence ---
  customVariants: CustomVariant[];

  // --- actions: selection FSM ---
  selectPiece(pieceId: PieceId | null): void;
  rotate(dir: 1 | -1): void;
  flip(): void;
  setHover(cell: Cell | null): void;
  clickCell(cell: Cell): void;
  passTurn(): void;
  undo(): void;

  // --- actions: game lifecycle ---
  newGame(variantKey?: string): void;
  loadGameRecord(record: GameRecord): void;
  exportGameRecord(): GameRecord;

  // --- actions: ui ---
  toggleMoveLog(): void;

  // --- actions: persistence ---
  saveCustomVariant(name: string, record: GameRecord): void;
  loadCustomVariant(id: string): void;
  deleteCustomVariant(id: string): void;
}

// ---------------------------------------------------------------------------
//  Private helpers (closures inside the create callback would work too,
//  but pulling these out makes them unit-testable without a store)
// ---------------------------------------------------------------------------

/** Build a CandidatePlacement from the current selection + hover. */
function buildHoverPlacement(
  shapes: Map<PieceId, CompiledShape>,
  color: ColorIndex,
  pieceId: PieceId,
  orientation: number,
  anchor: Cell,
): CandidatePlacement | null {
  const shape = shapes.get(pieceId);
  if (shape === undefined) return null;
  const orient = shape.orientations[orientation];
  if (orient === undefined) return null;
  return {
    colorIndex: color,
    pieceId,
    orientation,
    anchor,
    footprint: translate(orient, anchor),
  };
}

/** Walk the move log backward to find the most recent placement by
 *  `color` BEFORE index `beforeIdx`.  For undoPlacement's lastPlaced
 *  restoration. */
function priorPlacementBy(
  log: readonly PlayedTurn[],
  color: ColorIndex,
  beforeIdx: number,
): PieceId | undefined {
  for (let i = beforeIdx - 1; i >= 0; i--) {
    const m = log[i]!;
    if (m.kind === "place" && m.colorIndex === color) return m.pieceId;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
//  Store
// ---------------------------------------------------------------------------

export const useGameStore = create<GameStore>((set, get) => {
  // Boot with the default variant.  `loadGameRecord` does all the
  // heavy lifting — compile shapes, build ruleset, initial state.
  const bootRecord = VARIANTS[DEFAULT_VARIANT]!.build();
  const boot = loadGameRecord(bootRecord);

  /** Hydrate every engine-derived field from a LoadedGame. */
  function hydrate(loaded: LoadedGame) {
    const scores = score(loaded.gameState, loaded.shapes, loaded.record.scoring);
    const over = isGameOver(loaded.gameState, loaded.record.seating);
    set({
      record: loaded.record,
      shapes: loaded.shapes,
      ruleset: loaded.ruleset,
      seating: loaded.record.seating,
      gameState: loaded.gameState,
      moveLog: loaded.moveLog,
      scores,
      gameOver: over,
      selectedPiece: null,
      orientation: 0,
      hoverCell: null,
      hoverLegality: null,
    });
    // A freshly loaded game might land on a colour that's already
    // passed (if the record was exported mid-auto-pass-chain).  Run
    // the pass-skip once to be safe.
    _advanceUntilPlayable();
  }

  /** Recompute derived fields after a state transition. */
  function refresh(gs: GameState) {
    const { shapes, record, seating } = get();
    set({
      gameState: gs,
      scores: score(gs, shapes, record.scoring),
      gameOver: isGameOver(gs, seating),
    });
  }

  /** Recompute hoverLegality for the current selection.  Called after
   *  rotate/flip/setHover so the ghost colour updates live. */
  function recomputeHover() {
    const s = get();
    if (s.selectedPiece === null || s.hoverCell === null) {
      set({ hoverLegality: null });
      return;
    }
    const color = currentColor(s.gameState, s.seating);
    const placement = buildHoverPlacement(
      s.shapes, color, s.selectedPiece, s.orientation, s.hoverCell,
    );
    if (placement === null) {
      set({ hoverLegality: null });
      return;
    }
    const first = isFirstMove(s.gameState, color);
    set({ hoverLegality: s.ruleset.isLegal(s.gameState, placement, first) });
  }

  /**
   * Auto-pass loop.  After a placement (or after loading a game),
   * the NEXT colour might have no legal moves.  Pass them and keep
   * going until either someone can play or everyone's out.
   *
   * Each auto-pass is logged like a voluntary pass — the move log
   * shows the full turn sequence, gaps and all.  Replay will
   * re-derive the same passes from the same state.
   */
  function _advanceUntilPlayable() {
    const s = get();
    let gs = s.gameState;
    const newLog = [...s.moveLog];

    // Safety valve: never loop more than colour-count times.  If
    // the loop doesn't terminate in that many iterations, something's
    // structurally wrong and we'd rather stop than hang.
    const maxIters = s.seating.turnOrder.length;

    for (let i = 0; i < maxIters; i++) {
      if (isGameOver(gs, s.seating)) break;
      const color = currentColor(gs, s.seating);
      if (gs.passed.has(color)) {
        // Shouldn't happen — advanceTurn skips passed colours — but
        // cheap to handle.  Just advance again.
        gs = advanceTurn(gs, s.seating);
        continue;
      }
      const first = isFirstMove(gs, color);
      if (s.ruleset.hasAnyLegalMove(gs, color, s.shapes, first)) {
        break; // this colour can play — stop advancing
      }
      // Auto-pass.
      gs = passColor(gs, color);
      newLog.push({ kind: "pass", colorIndex: color, notation: encodePass(color) });
      gs = advanceTurn(gs, s.seating);
    }

    set({ moveLog: newLog });
    refresh(gs);
  }

  return {
    // --- initial state --------------------------------------------------
    record: boot.record,
    shapes: boot.shapes,
    ruleset: boot.ruleset,
    seating: boot.record.seating,
    gameState: boot.gameState,
    moveLog: boot.moveLog,
    scores: score(boot.gameState, boot.shapes, boot.record.scoring),
    gameOver: false,

    selectedPiece: null,
    orientation: 0,
    hoverCell: null,
    hoverLegality: null,

    showMoveLog: false,

    customVariants: readCustomVariants(),

    // --- selection FSM --------------------------------------------------

    selectPiece(pieceId) {
      const s = get();
      // Toggle: clicking the already-selected piece deselects.
      if (pieceId === s.selectedPiece) {
        set({ selectedPiece: null, orientation: 0, hoverLegality: null });
        return;
      }
      // Validate it's in the current colour's hand — the tray
      // shouldn't show pieces that aren't, but defence in depth.
      if (pieceId !== null) {
        const color = currentColor(s.gameState, s.seating);
        const hand = s.gameState.hands.get(color);
        if (hand === undefined || !hand.has(pieceId)) return;
      }
      set({ selectedPiece: pieceId, orientation: 0 });
      recomputeHover();
    },

    rotate(dir) {
      const s = get();
      if (s.selectedPiece === null) return;
      const shape = s.shapes.get(s.selectedPiece);
      if (shape === undefined) return;
      const n = shape.orientations.length;
      // Wrap with +n to keep the modulo positive for dir = -1.
      set({ orientation: (s.orientation + dir + n) % n });
      recomputeHover();
    },

    flip() {
      const s = get();
      if (s.selectedPiece === null) return;
      const shape = s.shapes.get(s.selectedPiece);
      if (shape === undefined) return;
      set({ orientation: shape.flipIndex[s.orientation]! });
      recomputeHover();
    },

    setHover(cell) {
      set({ hoverCell: cell });
      recomputeHover();
    },

    clickCell(cell) {
      const s = get();
      if (s.gameOver) return;
      if (s.selectedPiece === null) return;

      const color = currentColor(s.gameState, s.seating);
      const placement = buildHoverPlacement(
        s.shapes, color, s.selectedPiece, s.orientation, cell,
      );
      if (placement === null) return;

      const first = isFirstMove(s.gameState, color);
      const legality = s.ruleset.isLegal(s.gameState, placement, first);
      if (!legality.ok) {
        // Already showing red ghost from hover — just update in case
        // the click landed on a cell we hadn't hovered (touch
        // devices, or a fast click before onMouseEnter fired).
        set({ hoverCell: cell, hoverLegality: legality });
        return;
      }

      // Commit.
      const notation = encodePlacement(color, placement.pieceId, cell, s.orientation);
      const { next, played } = applyPlacement(s.gameState, placement, notation);
      const advanced = advanceTurn(next, s.seating);

      set({
        moveLog: [...s.moveLog, { kind: "place", ...played }],
        selectedPiece: null,
        orientation: 0,
        hoverCell: null,
        hoverLegality: null,
      });
      refresh(advanced);
      _advanceUntilPlayable();
    },

    passTurn() {
      // Voluntary pass.  The auto-pass loop handles the involuntary
      // case; this is for "I could place but I choose not to" — rare
      // in Blokus (why would you?) but legal.  Once you pass you're
      // OUT — can't come back in.  The UI gates this with a confirm.
      const s = get();
      if (s.gameOver) return;
      const color = currentColor(s.gameState, s.seating);
      if (s.gameState.passed.has(color)) return;

      let gs = passColor(s.gameState, color);
      gs = advanceTurn(gs, s.seating);
      set({
        moveLog: [...s.moveLog, { kind: "pass", colorIndex: color, notation: encodePass(color) }],
        selectedPiece: null,
        orientation: 0,
        hoverLegality: null,
      });
      refresh(gs);
      _advanceUntilPlayable();
    },

    undo() {
      // Pop turns off the log until we reach (and undo) a PLACEMENT.
      // Auto-passes in between get un-passed in the same stroke — the
      // user experience is "undo my last click", and the auto-passes
      // were a consequence of that click, not a separate decision.
      //
      // We don't undo through a VOLUNTARY pass that the current
      // player made — that was a deliberate click too.  But we have
      // no way to tell voluntary from auto in the log (both encode
      // identically).  For now, undo unwinds passes until it hits
      // a placement.  If that turns out to feel wrong, add a flag
      // to PlayedPass distinguishing voluntary from auto.
      const s = get();
      if (s.moveLog.length === 0) return;

      let gs = s.gameState;
      const log = [...s.moveLog];

      while (log.length > 0) {
        const last = log[log.length - 1]!;

        if (last.kind === "pass") {
          log.pop();
          gs = unpassColor(gs, last.colorIndex);
          gs = rewindTurnTo(gs, s.seating, last.colorIndex);
          continue;
        }

        // Placement.  Undo it and stop.
        log.pop();
        const prior = priorPlacementBy(log, last.colorIndex, log.length);
        gs = undoPlacement(gs, last, prior);
        gs = rewindTurnTo(gs, s.seating, last.colorIndex);
        break;
      }

      set({
        moveLog: log,
        selectedPiece: null,
        orientation: 0,
        hoverLegality: null,
      });
      refresh(gs);
      // Don't _advanceUntilPlayable() here — we just rewound TO a
      // playable state (that's why there was a placement to undo).
    },

    // --- game lifecycle -------------------------------------------------

    newGame(variantKey) {
      const key = variantKey ?? DEFAULT_VARIANT;
      const entry = VARIANTS[key];
      // Unknown key → fall back to current record, restarted.  This
      // keeps "New Game" on the HUD working even after loading a
      // custom variant (which has no key in VARIANTS).
      const record = entry !== undefined
        ? entry.build()
        : { ...get().record, moves: [], result: "in-progress" as const };
      hydrate(loadGameRecord(record));
    },

    loadGameRecord(record) {
      hydrate(loadGameRecord(record));
    },

    exportGameRecord() {
      const s = get();
      return exportGameRecord(s.record, s.moveLog, s.gameOver);
    },

    // --- ui -------------------------------------------------------------

    toggleMoveLog() {
      set((s) => ({ showMoveLog: !s.showMoveLog }));
    },

    // --- persistence ----------------------------------------------------

    saveCustomVariant(name, record) {
      const variant: CustomVariant = {
        id: newVariantId(),
        name,
        createdAt: new Date().toISOString(),
        // Strip moves — saved variants are game CONFIGS, not
        // games-in-progress.  Save-and-resume is a separate feature.
        record: { ...record, moves: [], result: "in-progress" },
      };
      const next = [...get().customVariants, variant];
      writeCustomVariants(next);
      set({ customVariants: next });
    },

    loadCustomVariant(id) {
      const v = get().customVariants.find((cv) => cv.id === id);
      if (v === undefined) return;
      hydrate(loadGameRecord(v.record));
    },

    deleteCustomVariant(id) {
      const next = get().customVariants.filter((cv) => cv.id !== id);
      writeCustomVariants(next);
      set({ customVariants: next });
    },
  };
});

// ---------------------------------------------------------------------------
//  Derived selectors — convenience hooks for components that need
//  computed values.  Keeping these here (rather than inline in every
//  component) means the computation happens once and the selector
//  returns a stable reference.
// ---------------------------------------------------------------------------

export const useCurrentColor = () =>
  useGameStore((s) => currentColor(s.gameState, s.seating));

export const useCurrentPlayer = () =>
  useGameStore((s) => currentPlayer(s.gameState, s.seating));
