/**
 * GameRecord import / export.
 *
 * One JSON file = one complete, replayable game: board definition,
 * piece catalog, starting position, move log.  Round-trippable —
 * export → close tab → import puts you at the exact same position.
 */

import type {
  BoardDefinition,
  GameRecord,
  PieceDefinition,
  PositionDefinition,
} from "../schemas";
import { parseUci } from "./notation";
import { RuleSet, type GameOverReason } from "./rules";
import {
  applyMove,
  stateFromPosition,
  type GameState,
} from "./state";
import { BoardTopology, buildTopology } from "./topology";
import { Color, sqKey, type PlayedMove, type SquareKey } from "./types";

// ---------------------------------------------------------------------------
//  Loaded game — everything the store needs to hydrate itself
// ---------------------------------------------------------------------------

export interface LoadedGame {
  record: GameRecord; // keep the original for re-export
  topology: BoardTopology;
  ruleset: RuleSet;
  pieceDefs: Map<string, PieceDefinition>;
  /** State after replaying all moves in `record.moves`. */
  currentState: GameState;
  /** Undo stack, oldest first. */
  moveLog: PlayedMove[];
}

/**
 * Hydrate a GameRecord.  Replays every move in `record.moves` to
 * reconstruct the current position + undo stack.
 *
 * Does NOT re-validate legality — the record is trusted.  If you want
 * to lint an untrusted import, call `ruleset.movesFrom` on each ply
 * yourself.
 */
export function loadGameRecord(record: GameRecord): LoadedGame {
  const topology = buildTopology(record.board);

  const pieceDefs = new Map<string, PieceDefinition>();
  for (const pd of record.pieces) pieceDefs.set(pd.id, pd);

  const ruleset = new RuleSet(record.pieces, {
    sliderRangeOverrides: record.board.sliderRangeOverrides,
    disabledPieces: new Set(record.board.disabledPieces ?? []),
  });

  let state = stateFromPosition(topology, record.start);
  const moveLog: PlayedMove[] = [];
  for (const uci of record.moves) {
    const [origin, dest, promo] = parseUci(uci, topology.nf, topology.nr);
    const { next, played } = applyMove(state, origin, dest, promo);
    state = next;
    moveLog.push(played);
  }

  return { record, topology, ruleset, pieceDefs, currentState: state, moveLog };
}

/**
 * Serialise the current game back to a GameRecord.  We rebuild the
 * `moves` array from the live undo stack (so it reflects undos) and
 * copy everything else from the original record.
 */
export function exportGameRecord(
  original: GameRecord,
  moveLog: PlayedMove[],
  result: GameOverReason | null,
): GameRecord {
  return {
    ...original,
    meta: {
      ...original.meta,
      createdAt: new Date().toISOString(),
    },
    moves: moveLog.map((m) => m.uci),
    result: result ?? "in-progress",
  };
}

// ---------------------------------------------------------------------------
//  Building a fresh GameRecord from loose parts (for presets)
// ---------------------------------------------------------------------------

export function buildGameRecord(
  board: BoardDefinition,
  pieces: PieceDefinition[],
  start: PositionDefinition,
  meta?: GameRecord["meta"],
): GameRecord {
  return {
    version: 1,
    meta,
    board,
    pieces,
    start,
    moves: [],
    result: "in-progress",
  };
}

// ---------------------------------------------------------------------------
//  GameState → PositionDefinition (for exporting a mid-game start)
// ---------------------------------------------------------------------------

export function stateToPosition(state: GameState): PositionDefinition {
  const placements: PositionDefinition["placements"] = [];
  for (const [key, p] of state.pieces) {
    const [f, r] = key.split(",").map(Number) as [number, number];
    placements.push({
      square: [f, r],
      pieceTypeId: p.typeId,
      color: p.color === Color.WHITE ? "white" : "black",
      facing: [p.facing[0], p.facing[1]],
      hasMoved: p.hasMoved,
    });
  }
  return {
    turn: state.turn === Color.WHITE ? "white" : "black",
    placements,
  };
}
