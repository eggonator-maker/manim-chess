/**
 * Zustand store — the single source of truth for game + UI state.
 *
 * Two operating modes, switched on `gameId`:
 *
 *   - Local (`gameId === null`): self-contained.  Move generation and
 *     validation run against the in-process engine.  Used for the
 *     position editor, preset scratching, and offline play.
 *
 *   - Server-backed (`gameId !== null`): the backend is authoritative.
 *     `_select` still uses the local engine for responsive highlighting
 *     (round trip for green dots feels laggy), but `_commitMove` sends
 *     the move to the server and hydrates from its response.  If
 *     client/server disagree, the server's state wins — the hydrate
 *     overwrites whatever the client's engine THOUGHT the new state
 *     would be.
 *
 * The selection FSM (`clickSquare`) is the same either way:
 *   1. Nothing selected + clicked own piece → select
 *   2. Selected + clicked legal dest → move
 *   3. Selected + clicked other own piece → reselect
 *   4. Anything else → deselect
 */

import { create } from "zustand";
import * as api from "../api/client";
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

/** Server seat assignment — null = open seat (anyone can move for that
 *  colour), or a user ID string.  Matches what GET /games/{id} returns. */
export interface Seats {
  white: string | null;
  black: string | null;
  yourSeat: "white" | "black" | null;
}

interface GameStore {
  // --- engine-owned --------------------------------------------------------
  /** The full game record.  Re-used verbatim on export. */
  record: GameRecord;
  topology: BoardTopology;
  ruleset: RuleSet;
  pieceDefs: Map<string, PieceDefinition>;
  gameState: GameState;
  moveLog: PlayedMove[];
  gameOver: GameOverReason | null;

  // --- server connection ---------------------------------------------------
  /** Server game ID, or null for local-only games.  Everything below
   *  the selection FSM branches on this. */
  gameId: string | null;
  /** Populated when gameId is set.  Tells the click handler which
   *  pieces you're allowed to pick up. */
  seats: Seats | null;
  /** True while a server round trip is in flight.  Distinct from
   *  `isAnimating` because a poll() doesn't animate anything. */
  isSyncing: boolean;

  // --- selection FSM (local-only, never sent to server) --------------------
  selected: Square | null;
  /** Populated on select.  Key = destination square. */
  legalDests: Map<SquareKey, CandidateMove>;

  // --- UI ------------------------------------------------------------------
  viewMode: ViewMode;
  /** Click-immunity guard while a move animation is in flight. */
  isAnimating: boolean;
  /** Which preset factory produced the current local game.  Null when
   *  server-backed OR when loaded from JSON (no factory to rebuild). */
  presetKey: string | null;
  boardFiles: number;
  boardRanks: number;

  // --- position editor (local-only, disabled when gameId !== null) ---------
  editorMode: boolean;
  editorBrush: EditorBrush;
  customPresets: CustomPreset[];

  // --- ledger (localStorage — independent of server games) -----------------
  players: PlayerSeats;
  gameLog: LoggedGame[];

  // --- actions -------------------------------------------------------------
  clickSquare: (sq: Square) => Promise<void>;
  deselect: () => void;
  undo: () => void;
  newGame: (presetKey?: string, nf?: number, nr?: number) => void;
  restart: () => void;
  setBoardDims: (d: { files?: number; ranks?: number }) => void;
  loadGameRecord: (record: GameRecord) => void;
  exportGameRecord: () => GameRecord;
  setViewMode: (m: ViewMode) => void;
  setAnimating: (a: boolean) => void;

  // --- server actions ------------------------------------------------------
  /** Fetch GET /games/{id} and hydrate the store.  Replaces any
   *  in-progress local game.  Call on GamePage mount. */
  connectToServerGame: (gameId: string) => Promise<void>;
  /** Re-fetch the current server game.  Call on a timer, or when the
   *  user clicks "refresh", or when they return from backgrounded
   *  tab.  No-op if not currently connected. */
  pollServerGame: () => Promise<void>;
  /** Clear the server connection and fall back to a fresh local
   *  preset.  Call on GamePage unmount / navigation away. */
  disconnectServerGame: () => void;

  // --- editor actions (local-only) -----------------------------------------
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
//  Hydration helpers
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

/** Hydrate from a server GameState response.  We trust the server's
 *  `record` (which includes the full move list) and replay it locally
 *  to get a moveLog + live engine state — then OVERRIDE gameOver with
 *  the server's value.  If client and server engines ever disagree
 *  about a terminal position, the server is right. */
function hydrateFromServerState(server: api.GameState) {
  const loaded = loadGameRecord(server.record);
  return {
    record: loaded.record,
    topology: loaded.topology,
    ruleset: loaded.ruleset,
    pieceDefs: loaded.pieceDefs,
    gameState: loaded.currentState,
    moveLog: loaded.moveLog,
    gameOver: server.gameOver,  // server wins
    selected: null,
    legalDests: new Map<SquareKey, CandidateMove>(),
    boardFiles: server.record.board.n,
    boardRanks: server.record.board.m ?? server.record.board.n,
  };
}

// ---------------------------------------------------------------------------
//  Store
// ---------------------------------------------------------------------------

const clampDim = (n: number) =>
  Number.isFinite(n)
    ? Math.min(MAX_BOARD_SIZE, Math.max(MIN_BOARD_SIZE, Math.floor(n)))
    : MIN_BOARD_SIZE;

export const useGameStore = create<GameStore>((set, get) => {
  // Initial hydration from the default preset at the default square
  // size — this is the "nothing loaded yet" state.  GamePage will
  // overwrite it with connectToServerGame() on mount.
  const initial = hydrate(
    loadGameRecord(
      PRESETS[DEFAULT_PRESET]!.build(DEFAULT_BOARD_SIZE, DEFAULT_BOARD_SIZE),
    ),
  );

  return {
    ...initial,
    viewMode: "3d",
    isAnimating: false,
    presetKey: DEFAULT_PRESET,
    boardFiles: DEFAULT_BOARD_SIZE,
    boardRanks: DEFAULT_BOARD_SIZE,

    gameId: null,
    seats: null,
    isSyncing: false,

    editorMode: false,
    editorBrush: { typeId: STD_PIECES.PAWN, color: Color.WHITE },
    customPresets: readCustomPresets(),
    players: readPlayers(),
    gameLog: readGameLog(),

    // ---------------------------------------------------------------
    //  Selection FSM — single entry point for all board clicks.
    // ---------------------------------------------------------------

    clickSquare: async (sq: Square) => {
      // Editor routing at the very top — painting is always allowed
      // (you WANT to paint your way out of mate-in-0).  Editor mode
      // is disabled for server games, so this branch can only fire
      // when gameId === null.
      if (get().editorMode) {
        get().paintSquare(sq);
        return;
      }

      const { gameState, selected, legalDests, isAnimating, gameOver, seats } = get();

      if (isAnimating || gameOver) return;

      const occupant = pieceAt(gameState, sq);

      // Seat gate for server games: only select pieces of your own
      // colour.  yourSeat === null means "open seat — you can play
      // for either side" (sandbox mode), so no gating then.
      const canSelect = (p: Piece): boolean => {
        if (p.color !== gameState.turn) return false;
        if (seats === null || seats.yourSeat === null) return true; // local OR open seat
        const myColor = seats.yourSeat === "white" ? Color.WHITE : Color.BLACK;
        return p.color === myColor;
      };

      // --- branch 1: nothing selected -----------------------------
      if (selected === null) {
        if (occupant && canSelect(occupant)) {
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
      if (occupant && canSelect(occupant)) {
        if (!sqEq(sq, selected)) {
          await _select(sq);
        } else {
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
      // Server games don't have an undo endpoint — the move log on
      // the server is append-only.  Quietly no-op instead of
      // corrupting the local view.
      if (get().gameId !== null) return;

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
        gameId: null,     // newGame always drops any server connection
        seats: null,
        presetKey: key,
        boardFiles: files,
        boardRanks: ranks,
      });
    },

    restart: () => {
      const { presetKey, record, gameId } = get();
      // Server games can't be restarted from here — that'd be a new
      // server-side game.  Caller should use the lobby's "new game"
      // flow instead.
      if (gameId !== null) return;
      if (presetKey !== null) {
        get().newGame();
      } else {
        get().loadGameRecord({ ...record, moves: [], result: "in-progress" });
      }
    },

    setBoardDims: ({ files, ranks }) => {
      const { presetKey, boardFiles, boardRanks, gameId } = get();
      // Dimension spinners are irrelevant to a server game — the
      // board shape is fixed once the game is created.
      if (gameId !== null) return;
      const nf = files !== undefined ? clampDim(files) : boardFiles;
      const nr = ranks !== undefined ? clampDim(ranks) : boardRanks;
      if (nf === boardFiles && nr === boardRanks) return;
      if (presetKey === null) {
        set({ boardFiles: nf, boardRanks: nr });
        return;
      }
      get().newGame(presetKey, nf, nr);
    },

    loadGameRecord: (record: GameRecord) => {
      set({
        ...hydrate(loadGameRecord(record)),
        gameId: null,
        seats: null,
        presetKey: null,
        boardFiles: record.board.n,
        boardRanks: record.board.m ?? record.board.n,
      });
    },

    exportGameRecord: () => {
      const { record, moveLog, gameOver, players } = get();
      const out = exportGameRecord(record, moveLog, gameOver);
      if (players.white || players.black) {
        out.meta = {
          ...out.meta,
          players: { white: players.white, black: players.black },
        };
      }
      return out;
    },

    // ---------------------------------------------------------------
    //  Server connection
    // ---------------------------------------------------------------

    connectToServerGame: async (gameId: string) => {
      set({ isSyncing: true, editorMode: false });
      try {
        const server = await api.getGame(gameId);
        set({
          ...hydrateFromServerState(server),
          gameId: server.id,
          seats: server.seats,
          presetKey: null,
          isSyncing: false,
        });
      } catch (e) {
        set({ isSyncing: false });
        throw e; // let the page's error boundary handle it
      }
    },

    pollServerGame: async () => {
      const { gameId } = get();
      if (gameId === null) return;
      set({ isSyncing: true });
      try {
        const server = await api.getGame(gameId);
        // Only re-hydrate if the server's ply count differs — avoids
        // clobbering a mid-selection click if nothing changed.  (A
        // more thorough check would compare the full move list, but
        // ply count is enough for "did my opponent move".)
        if (server.ply !== get().moveLog.length) {
          set({
            ...hydrateFromServerState(server),
            gameId: server.id,
            seats: server.seats,
          });
        } else {
          // Seats might have changed (someone joined an open seat)
          // even if the board didn't.  Cheap update.
          set({ seats: server.seats });
        }
      } catch (e) {
        console.warn("poll failed:", e);
      } finally {
        set({ isSyncing: false });
      }
    },

    disconnectServerGame: () => {
      // Fall back to a fresh local game.  The lobby page re-establishes
      // a server connection on its own mount, so this doesn't need to
      // be clever about what state to preserve.
      get().newGame();
    },

    // ---------------------------------------------------------------
    //  UI
    // ---------------------------------------------------------------

    setViewMode: (m) => set({ viewMode: m }),
    setAnimating: (a) => set({ isAnimating: a }),

    // ---------------------------------------------------------------
    //  Position editor (local-only)
    // ---------------------------------------------------------------

    setEditorMode: (on) => {
      // Editor doesn't make sense against a server game — you can't
      // paint pieces onto someone else's board.
      if (get().gameId !== null) return;
      const { editorMode, gameState, record, ruleset } = get();
      if (on === editorMode) return;

      if (on) {
        set({
          editorMode: true,
          moveLog: [],
          selected: null,
          legalDests: new Map(),
          gameOver: null,
        });
      } else {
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
        if (!next.has(key)) return;
        next.delete(key);
      } else {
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

      const next = [preset, ...customPresets];
      set({ customPresets: next });
      writeCustomPresets(next);
    },

    loadCustomPreset: (id) => {
      const preset = get().customPresets.find((p) => p.id === id);
      if (!preset) return;
      set({
        ...hydrate(loadGameRecord(preset.record)),
        gameId: null,
        seats: null,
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

  /** Select `sq` and populate the highlight map.  Uses the LOCAL
   *  engine even for server games — the client's ruleset was hydrated
   *  from the server's record, so it knows the same pieces.  If they
   *  diverge (client-only bug), the server will reject the move at
   *  commit time anyway. */
  async function _select(sq: Square) {
    set({ selected: sq, legalDests: new Map() });

    // Local engine answer is instant — no latency, no stale-response
    // guard needed.
    const { ruleset, gameState } = get();
    const moves = ruleset.movesFrom(gameState, sq);

    const dests = new Map<SquareKey, CandidateMove>();
    for (const m of moves) dests.set(sqKey(m.destination), m);
    set({ legalDests: dests });
  }

  /** Commit a move.  Branches on `gameId`:
   *  - local: apply via the engine, update moveLog, log terminal state
   *  - server: POST /move, hydrate from the server's response */
  async function _commitMove(cand: CandidateMove) {
    const { gameId } = get();
    set({ isAnimating: true });
    try {
      if (gameId === null) {
        _commitLocal(cand);
        return;
      }

      // ---- server path ---------------------------------------------
      const resp = await api.validateMove({
        gameId,
        origin: cand.origin,
        destination: cand.destination,
        promotion: cand.promotion,
      });

      if (!resp.ok) {
        // Server says no.  Usually "not your turn" (opponent moved
        // while you were selecting) or the client's engine predicted
        // a legal move the server disagrees with (bug).  Either way:
        // deselect, and the next poll() will resync.
        console.warn("move rejected:", resp.reason);
        set({ selected: null, legalDests: new Map() });
        return;
      }

      // Server accepted — its response carries the new state.  We
      // could apply locally and hope to agree, but hydrating straight
      // from the server's record is drift-proof.  The server doesn't
      // echo back `seats`, so keep the existing ones.
      const { seats } = get();
      set({
        ...hydrateFromServerState({
          ...resp.state,
          id: gameId,
          seats: seats ?? { white: null, black: null, yourSeat: null },
        }),
        gameId,
        seats,
      });
    } finally {
      set({ isAnimating: false });
    }
  }

  /** The legacy local-engine commit path — no network, instant. */
  function _commitLocal(cand: CandidateMove) {
    const { gameState, moveLog, ruleset, record, players, gameLog } = get();
    const { next, played } = applyMove(
      gameState,
      cand.origin,
      cand.destination,
      cand.promotion,
    );

    const over = ruleset.gameOver(next);
    let nextGameLog = gameLog;
    if (over !== null) {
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
        plies: moveLog.length + 1,
      };
      nextGameLog = [entry, ...gameLog];
      writeGameLog(nextGameLog);
    }

    set({
      gameState: next,
      moveLog: [...moveLog, played],
      gameOver: over,
      gameLog: nextGameLog,
      selected: null,
      legalDests: new Map(),
    });
  }
});
