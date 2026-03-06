/**
 * Zustand store — the single source of truth for game + UI state.
 *
 * The selection FSM (`clickSquare`) is a direct port of
 * manim_chess/interactive.py:InteractiveChess.on_mouse_press:
 *
 *   1. Nothing selected + clicked own piece → select
 *   2. Selected + clicked legal dest → move
 *   3. Selected + clicked other own piece → reselect
 *   4. Anything else → deselect
 *
 * All move validation goes through the mock API, not the local engine
 * directly — so when the real server shows up only `api/mockApi.ts`
 * changes.
 */

import { create } from "zustand";
import * as api from "../api/mockApi";
import type { GameOverReason, RuleSet } from "../engine/rules";
import {
  exportGameRecord,
  loadGameRecord,
  stateToPosition,
  type LoadedGame,
} from "../engine/serialization";
import { applyMove, pieceAt, undoMove, type GameState } from "../engine/state";
import type { BoardTopology } from "../engine/topology";
import {
  Color,
  sqEq,
  sqKey,
  STD_PIECES,
  type CandidateMove,
  type Piece,
  type PieceTypeId,
  type PlayedMove,
  type Square,
  type SquareKey,
} from "../engine/types";
import {
  DEFAULT_BOARD_SIZE,
  DEFAULT_PRESET,
  MAX_BOARD_SIZE,
  MIN_BOARD_SIZE,
  PRESETS,
} from "../presets";
import type { GameRecord, PieceDefinition } from "../schemas";
import {
  newPresetId,
  readCustomPresets,
  writeCustomPresets,
  type CustomPreset,
} from "./customPresets";
import {
  newGameLogId,
  readGameLog,
  readPlayers,
  writeGameLog,
  writePlayers,
  type LoggedGame,
  type PlayerSeats,
} from "./ledger";

// ---------------------------------------------------------------------------
//  Store shape
// ---------------------------------------------------------------------------

export type ViewMode = "2d" | "3d";

/** What you paint with in editor mode.  "erase" is its own sentinel
 *  rather than {typeId: null} so the brush button grid can treat it as
 *  a seventh kind of tile and the type system never lets you
 *  accidentally set() a null-typeId piece. */
export type EditorBrush =
  | { typeId: PieceTypeId; color: Color }
  | "erase";

interface GameStore {
  // --- engine-owned --------------------------------------------------------
  /** The full imported record.  Re-used verbatim on export. */
  record: GameRecord;
  topology: BoardTopology;
  ruleset: RuleSet;
  pieceDefs: Map<string, PieceDefinition>;
  gameState: GameState;
  moveLog: PlayedMove[];
  gameOver: GameOverReason | null;

  // --- selection FSM (local-only, never sent to server) --------------------
  selected: Square | null;
  /** Populated on select.  Key = destination square. */
  legalDests: Map<SquareKey, CandidateMove>;

  // --- UI ------------------------------------------------------------------
  viewMode: ViewMode;
  /** Click-immunity guard while a move animation is in flight.
   *  Port of `InteractiveChess._animating`. */
  isAnimating: boolean;
  /** Which preset factory produced the current game.  Lets the size
   *  controls rebuild the right variant when you spin a dimension.
   *  `null` when the current game came from a JSON import (no preset
   *  to rebuild). */
  presetKey: string | null;
  /** Current board dimensions — persist across preset switches so
   *  going flat→cylinder keeps your chosen shape.  Tracked separately
   *  so you can spin files without touching ranks. */
  boardFiles: number;
  boardRanks: number;

  // --- position editor -----------------------------------------------------
  /** When true, clickSquare paints instead of running the selection
   *  FSM.  Both view layers route through clickSquare so flipping this
   *  one flag re-purposes all their tile-click handling without them
   *  knowing. */
  editorMode: boolean;
  editorBrush: EditorBrush;
  /** User-saved starting positions.  In-memory mirror of
   *  localStorage; every mutation writes through. */
  customPresets: CustomPreset[];

  // --- ledger --------------------------------------------------------------
  /** Who's sitting where.  Persisted on change; hydrated at module-
   *  eval like customPresets.  Not used by the engine — purely for
   *  stamping logged games / preset authors / export metadata. */
  players: PlayerSeats;
  /** Auto-appended at game-over, NOT undone by undo().  See
   *  _commitMove. */
  gameLog: LoggedGame[];

  // --- actions -------------------------------------------------------------
  clickSquare: (sq: Square) => Promise<void>;
  deselect: () => void;
  undo: () => void;
  newGame: (presetKey?: string, nf?: number, nr?: number) => void;
  /** Start over from whatever `record.start` currently is.
   *  Differs from `newGame()` in one case: when `presetKey === null`
   *  (imported game or loaded custom position), `newGame()` would fall
   *  back to DEFAULT_PRESET and LOSE your custom start — `restart()`
   *  reloads from the record you already have.  For preset games the
   *  two are equivalent (the factory rebuilds the same record). */
  restart: () => void;
  /** Spin one or both dimensions.  Partial update: `{files: 10}`
   *  leaves ranks where they are.  Rebuilds the game (discarding
   *  the move log) because you can't port a half-played position
   *  onto a differently-sized board. */
  setBoardDims: (d: { files?: number; ranks?: number }) => void;
  loadGameRecord: (record: GameRecord) => void;
  exportGameRecord: () => GameRecord;
  setViewMode: (m: ViewMode) => void;
  setAnimating: (a: boolean) => void;

  // --- editor actions ------------------------------------------------------
  setEditorMode: (on: boolean) => void;
  setEditorBrush: (b: EditorBrush) => void;
  paintSquare: (sq: Square) => void;
  clearBoard: () => void;
  setTurn: (c: Color) => void;
  saveCustomPreset: (name: string, author: string) => void;
  loadCustomPreset: (id: string) => void;
  deleteCustomPreset: (id: string) => void;

  // --- ledger actions ------------------------------------------------------
  setPlayer: (seat: keyof PlayerSeats, id: string) => void;
  deleteLoggedGame: (id: string) => void;
}

// ---------------------------------------------------------------------------
//  Hydration helper
// ---------------------------------------------------------------------------

function hydrate(loaded: LoadedGame) {
  const gameOver = loaded.ruleset.gameOver(loaded.currentState);
  return {
    record: loaded.record,
    topology: loaded.topology,
    ruleset: loaded.ruleset,
    pieceDefs: loaded.pieceDefs,
    gameState: loaded.currentState,
    moveLog: loaded.moveLog,
    gameOver,
    selected: null,
    legalDests: new Map<SquareKey, CandidateMove>(),
  };
}

// ---------------------------------------------------------------------------
//  Store
// ---------------------------------------------------------------------------

/** Clamp one axis.  Applied independently to files and ranks — a 4×16
 *  board is fine, both axes are in-range on their own.  Also guards
 *  against `valueAsNumber` returning NaN when the user backspaces the
 *  input empty: NaN falls through both comparisons, Math.floor(NaN) is
 *  still NaN, and Math.max(MIN, NaN) is NaN.  Catch it first. */
const clampDim = (n: number) =>
  Number.isFinite(n)
    ? Math.min(MAX_BOARD_SIZE, Math.max(MIN_BOARD_SIZE, Math.floor(n)))
    : MIN_BOARD_SIZE;

export const useGameStore = create<GameStore>((set, get) => {
  // Initial hydration from the default preset at the default square size.
  const initial = hydrate(
    loadGameRecord(
      PRESETS[DEFAULT_PRESET]!.build(DEFAULT_BOARD_SIZE, DEFAULT_BOARD_SIZE),
    ),
  );

  // Bind the mock API to read live state from this store.  The API
  // layer pulls rather than the store pushing, so the dep arrow points
  // store → api as designed.
  api.bindLocalContext({
    getState: () => get().gameState,
    getRuleset: () => get().ruleset,
  });

  return {
    ...initial,
    viewMode: "3d",
    isAnimating: false,
    presetKey: DEFAULT_PRESET,
    boardFiles: DEFAULT_BOARD_SIZE,
    boardRanks: DEFAULT_BOARD_SIZE,

    editorMode: false,
    // Default brush is white pawn — the piece you're most likely to
    // place lots of, and the least destructive thing to accidentally
    // stamp when you enter editor mode and click without thinking.
    editorBrush: { typeId: STD_PIECES.PAWN, color: Color.WHITE },
    customPresets: readCustomPresets(),
    players: readPlayers(),
    gameLog: readGameLog(),

    // ---------------------------------------------------------------
    //  The selection FSM.  Single entry point — both view layers
    //  dispatch here and let the store decide what the click means.
    // ---------------------------------------------------------------

    clickSquare: async (sq: Square) => {
      // Editor routing lives at the very top — above the animation
      // and game-over guards — because painting is always allowed.
      // You specifically WANT to be able to paint your way out of a
      // mate-in-0 position.
      if (get().editorMode) {
        get().paintSquare(sq);
        return;
      }

      const { gameState, selected, legalDests, isAnimating, gameOver } = get();

      if (isAnimating || gameOver) return;

      const occupant = pieceAt(gameState, sq);

      // --- branch 1: nothing selected -----------------------------
      if (selected === null) {
        if (occupant && occupant.color === gameState.turn) {
          await _select(sq);
        }
        return;
      }

      // --- branch 2: clicked a legal destination ------------------
      const cand = legalDests.get(sqKey(sq));
      if (cand) {
        await _commitMove(cand);
        return;
      }

      // --- branch 3: clicked another of our own pieces → reselect -
      if (occupant && occupant.color === gameState.turn) {
        if (!sqEq(sq, selected)) {
          await _select(sq);
        } else {
          // clicked the already-selected piece → toggle off
          get().deselect();
        }
        return;
      }

      // --- branch 4: anything else → cancel -----------------------
      get().deselect();
    },

    deselect: () => {
      set({ selected: null, legalDests: new Map() });
    },

    // ---------------------------------------------------------------
    //  Undo / new game
    // ---------------------------------------------------------------

    undo: () => {
      const { gameState, moveLog, ruleset } = get();
      if (moveLog.length === 0) return;
      const last = moveLog[moveLog.length - 1]!;
      const prev = undoMove(gameState, last);
      set({
        gameState: prev,
        moveLog: moveLog.slice(0, -1),
        gameOver: ruleset.gameOver(prev),
        selected: null,
        legalDests: new Map(),
      });
    },

    newGame: (presetKey, nf, nr) => {
      const key = presetKey ?? get().presetKey ?? DEFAULT_PRESET;
      const preset = PRESETS[key];
      if (!preset) throw new Error(`unknown preset: ${key}`);
      const files = clampDim(nf ?? get().boardFiles);
      const ranks = clampDim(nr ?? get().boardRanks);
      set({
        ...hydrate(loadGameRecord(preset.build(files, ranks))),
        presetKey: key,
        boardFiles: files,
        boardRanks: ranks,
      });
    },

    restart: () => {
      const { presetKey, record } = get();
      if (presetKey !== null) {
        // Rebuild from the factory — fresh record, presetKey stays
        // set so the size spinners stay live.
        get().newGame();
      } else {
        // Imported or custom position.  Reload from record.start
        // with the move list wiped — we want a fresh game FROM this
        // start, not a replay to wherever the record's moves end.
        // (An imported record can legitimately have moves in it.)
        get().loadGameRecord({ ...record, moves: [], result: "in-progress" });
      }
    },

    setBoardDims: ({ files, ranks }) => {
      const { presetKey, boardFiles, boardRanks } = get();
      const nf = files !== undefined ? clampDim(files) : boardFiles;
      const nr = ranks !== undefined ? clampDim(ranks) : boardRanks;
      if (nf === boardFiles && nr === boardRanks) return;
      if (presetKey === null) {
        // Imported game — no preset to rebuild from.  Park the knobs
        // so the UI stays in sync; the user can pick a preset from
        // the dropdown to actually get a game at this shape.
        set({ boardFiles: nf, boardRanks: nr });
        return;
      }
      // Rebuilding discards the game in progress.  Intentional —
      // there's no sane way to carry a half-played 8×8 game onto a
      // 10×12 board.
      get().newGame(presetKey, nf, nr);
    },

    loadGameRecord: (record: GameRecord) => {
      // An imported game carries its own dimensions.  Mirror them
      // into the store so the UI spinners show the truth, and clear
      // presetKey so the spinners know there's nothing to rebuild
      // from.  `m` is optional (pre-N×M exports) → square fallback.
      set({
        ...hydrate(loadGameRecord(record)),
        presetKey: null,
        boardFiles: record.board.n,
        boardRanks: record.board.m ?? record.board.n,
      });
    },

    exportGameRecord: () => {
      const { record, moveLog, gameOver, players } = get();
      const out = exportGameRecord(record, moveLog, gameOver);
      // Bake seat names into meta.players.  Schema slot already
      // exists (schemas/index.ts:118), just nobody filled it.  Only
      // write the key if at least one seat is named — keeps exports
      // from a never-configured install byte-identical to before.
      if (players.white || players.black) {
        out.meta = {
          ...out.meta,
          players: { white: players.white, black: players.black },
        };
      }
      return out;
    },

    // ---------------------------------------------------------------
    //  UI
    // ---------------------------------------------------------------

    setViewMode: (m) => set({ viewMode: m }),
    setAnimating: (a) => set({ isAnimating: a }),

    // ---------------------------------------------------------------
    //  Position editor
    // ---------------------------------------------------------------

    setEditorMode: (on) => {
      const { editorMode, gameState, record, ruleset } = get();
      if (on === editorMode) return;

      if (on) {
        // Entering: keep the current pieces (common flow is "tweak
        // one thing from here") but wipe the move log — that history
        // belongs to the game-in-progress, and once you've painted a
        // queen onto e4 the undo stack is nonsense.  Also wipe the
        // selection so leftover highlights from play mode don't sit
        // there looking clickable.
        set({
          editorMode: true,
          moveLog: [],
          selected: null,
          legalDests: new Map(),
          gameOver: null,
        });
      } else {
        // Exiting: bake the live arrangement into `record.start`.
        // Without this, a subsequent Export would write the STALE
        // position (whatever record.start was before editing), not
        // what you just built.  Same reason `gameOver` needs a fresh
        // probe — you might have built a position that's already
        // mate, and the HUD should say so.
        const start = stateToPosition(gameState);
        set({
          editorMode: false,
          record: { ...record, start, moves: [], result: "in-progress" },
          gameOver: ruleset.gameOver(gameState),
        });
      }
    },

    setEditorBrush: (b) => set({ editorBrush: b }),

    paintSquare: (sq) => {
      const { gameState, editorBrush } = get();
      const key = sqKey(sq);
      const next = new Map(gameState.pieces);

      if (editorBrush === "erase") {
        if (!next.has(key)) return; // no-op; skip the set() so the
        next.delete(key);           // Pieces3D memo doesn't rerun
      } else {
        // hasMoved:false — this is a STARTING position.  A pawn you
        // paint on rank 2 should still have its double-push.  If you
        // entered editor mode mid-game and there are pieces you
        // DIDN'T touch, those keep their hasMoved from play — which
        // is correct: you're editing around them, not resetting them.
        // Erase + re-paint if you want a piece reset.
        const p: Piece = {
          typeId: editorBrush.typeId,
          color: editorBrush.color,
          facing: editorBrush.color === Color.WHITE ? [0, 1] : [0, -1],
          hasMoved: false,
        };
        next.set(key, p);
      }

      set({ gameState: { ...gameState, pieces: next } });
    },

    clearBoard: () => {
      const { gameState } = get();
      if (gameState.pieces.size === 0) return;
      set({ gameState: { ...gameState, pieces: new Map() } });
    },

    setTurn: (c) => {
      const { gameState } = get();
      if (gameState.turn === c) return;
      set({ gameState: { ...gameState, turn: c } });
    },

    saveCustomPreset: (name, author) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const { gameState, record, customPresets } = get();

      // Snapshot the LIVE board state, not `record.start`.  In editor
      // mode those diverge (record.start is only synced on exit).
      // Outside editor mode they're identical but the live state is
      // the authoritative one anyway.
      const snapshot: GameRecord = {
        ...record,
        meta: { title: trimmed, createdAt: new Date().toISOString() },
        start: stateToPosition(gameState),
        moves: [],
        result: "in-progress",
      };

      const preset: CustomPreset = {
        id: newPresetId(),
        name: trimmed,
        author: author.trim(),
        createdAt: snapshot.meta!.createdAt!,
        record: snapshot,
      };

      // Prepend — newest first in the sidebar.
      const next = [preset, ...customPresets];
      set({ customPresets: next });
      writeCustomPresets(next);
    },

    loadCustomPreset: (id) => {
      const preset = get().customPresets.find((p) => p.id === id);
      if (!preset) return;
      // Same path as file import.  Clears presetKey (so the topology
      // spinners disable — correct, because a custom position is tied
      // to a specific board shape) and drops out of editor mode
      // (you're loading to play, not to keep editing).
      set({
        ...hydrate(loadGameRecord(preset.record)),
        presetKey: null,
        boardFiles: preset.record.board.n,
        boardRanks: preset.record.board.m ?? preset.record.board.n,
        editorMode: false,
      });
    },

    deleteCustomPreset: (id) => {
      const next = get().customPresets.filter((p) => p.id !== id);
      set({ customPresets: next });
      writeCustomPresets(next);
    },

    // ---------------------------------------------------------------
    //  Ledger
    // ---------------------------------------------------------------

    setPlayer: (seat, id) => {
      const next = { ...get().players, [seat]: id };
      set({ players: next });
      writePlayers(next);
    },

    deleteLoggedGame: (id) => {
      const next = get().gameLog.filter((g) => g.id !== id);
      set({ gameLog: next });
      writeGameLog(next);
    },
  };

  // =================================================================
  //  Private helpers (closure-scoped, not on the public interface)
  // =================================================================

  /** Select `sq`, fetch its legal moves from the (mock) server, and
   *  populate the highlight map. */
  async function _select(sq: Square) {
    // Optimistic: mark selected immediately so the blue ring shows up
    // while we wait for the server.
    set({ selected: sq, legalDests: new Map() });

    const { moves } = await api.fetchLegalMoves({
      gameId: "local",
      square: sq,
    });

    // Guard: if the user clicked somewhere else while we were
    // waiting, drop this response on the floor.
    if (get().selected === null || !sqEq(get().selected!, sq)) return;

    const dests = new Map<SquareKey, CandidateMove>();
    for (const m of moves) dests.set(sqKey(m.destination), m);
    set({ legalDests: dests });
  }

  /** Validate via the (mock) server, then commit to local state. */
  async function _commitMove(cand: CandidateMove) {
    set({ isAnimating: true });
    try {
      const resp = await api.validateMove({
        gameId: "local",
        origin: cand.origin,
        destination: cand.destination,
        promotion: cand.promotion,
      });

      if (!resp.ok) {
        // Server says no.  In the mock this only happens if the
        // store's state drifted from the "server" state, which can't
        // happen today.  When the real server exists, this is where
        // "your opponent moved first" surfaces.
        console.warn("move rejected:", resp.reason);
        set({ selected: null, legalDests: new Map() });
        return;
      }

      const { gameState, moveLog, ruleset, record, players, gameLog } = get();
      const { next, played } = applyMove(
        gameState,
        resp.move.origin,
        resp.move.destination,
        resp.move.promotion,
      );

      // Compute terminal state once.  If the game just ended, the
      // mating move lands in the ledger in the same set() as the
      // board update — one render, one persist, no window where
      // the HUD shows mate but the leaderboard is one frame behind.
      const over = ruleset.gameOver(next);
      let nextGameLog = gameLog;
      if (over !== null) {
        // applyMove already flipped the turn (state.ts:183), so
        // `next.turn` is the side with NO legal moves — the side
        // that's mated or stalemated.  On checkmate the winner is
        // the OTHER colour; on stalemate nobody.
        const loserSeat = next.turn === Color.WHITE ? "white" : "black";
        const entry: LoggedGame = {
          id: newGameLogId(),
          at: new Date().toISOString(),
          white: players.white,
          black: players.black,
          result: over,
          winner:
            over === "checkmate"
              ? loserSeat === "white" ? "black" : "white"
              : null,
          board: record.board.name,
          plies: moveLog.length + 1, // +1 = the move we just played
        };
        nextGameLog = [entry, ...gameLog];
        writeGameLog(nextGameLog);
        // undo() deliberately does NOT pop this — a logged result is
        // a historical fact.  You can undo the move and play on, and
        // if you reach mate again that logs too.  The ledger is an
        // append-only record of "game-over was observed", not a
        // projection of current board state.
      }

      set({
        gameState: next,
        moveLog: [...moveLog, played],
        gameOver: over,
        gameLog: nextGameLog,
        selected: null,
        legalDests: new Map(),
      });
    } finally {
      set({ isAnimating: false });
    }
  }
});
