/**
 * GameRecord ↔ runtime state.
 *
 * `loadGameRecord()` is the one hydration path.  It takes JSON,
 * compiles the shape catalogue (precomputing every orientation),
 * builds a RuleSet, constructs a fresh GameState, then REPLAYS every
 * move in `record.moves` through the same transitions the UI uses.
 * A loaded game lands on exactly the state it would have had if
 * every move were clicked out live.  No separate "load snapshot" —
 * the moves ARE the snapshot.
 *
 * This makes replay the single source of truth.  If the engine's
 * transitions change in a way that breaks old records, we want that
 * to surface as a loud replay failure, not a silent state mismatch.
 */

import type { GameRecord, PieceShape } from "../schemas";
import { encodePass, encodePlacement, parseNotation } from "./notation";
import { RuleSet } from "./rules";
import { isConnected, normalize, uniqueOrientations } from "./shapes";
import {
  advanceTurn,
  applyPlacement,
  initialState,
  isFirstMove,
  passColor,
  type GameState,
} from "./state";
import {
  translate,
  type CandidatePlacement,
  type CompiledShape,
  type PlayedTurn,
} from "./types";

// ---------------------------------------------------------------------------
//  Shape compilation
// ---------------------------------------------------------------------------

/**
 * One-time compilation of the piece catalogue.  Validates connectivity,
 * precomputes orientations, builds the id→shape index.
 *
 * Throws on invalid input — this runs at load time, before any UI is
 * up, so failing loud here is fine.  A disconnected polyomino or
 * duplicate id indicates a broken variant file.
 */
export function compileShapes(
  pieces: readonly PieceShape[],
): Map<string, CompiledShape> {
  const out = new Map<string, CompiledShape>();

  for (const p of pieces) {
    if (out.has(p.id)) {
      throw new Error(`duplicate piece id: ${p.id}`);
    }
    if (p.cells.length === 0) {
      throw new Error(`piece ${p.id} has no cells`);
    }
    // The schema says (0,0) must be in cells, but we don't actually
    // need that invariant at runtime — normalize() shifts everything
    // to the origin anyway.  Silently tolerate hand-authored shapes
    // that forgot; the normalized form is what we use.
    if (!isConnected(p.cells)) {
      throw new Error(`piece ${p.id} is not connected`);
    }

    const { orientations, flipIndex } = uniqueOrientations(p.cells);
    out.set(p.id, {
      id: p.id,
      name: p.name,
      size: p.cells.length,
      orientations,
      flipIndex,
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
//  Loaded game — everything the store needs
// ---------------------------------------------------------------------------

export interface LoadedGame {
  record: GameRecord;
  shapes: Map<string, CompiledShape>;
  ruleset: RuleSet;
  gameState: GameState;
  moveLog: PlayedTurn[];
}

/**
 * Hydrate a GameRecord.  Compiles shapes, builds ruleset, replays
 * every move.
 *
 * Replay does NOT re-validate legality.  We trust that the moves in a
 * saved record were legal when they were played — re-validating would
 * just slow load, and if the engine's rules have changed since the
 * record was saved, failing the replay is the correct behaviour
 * anyway (loud, not silent).  The moves DO go through the same
 * state-transition functions as live play, so any change to those
 * functions propagates.
 */
export function loadGameRecord(record: GameRecord): LoadedGame {
  const shapes = compileShapes(record.pieces);
  const ruleset = new RuleSet(record.rules, record.board);

  // Colours in play = unique entries in turnOrder.  A colour defined
  // in `seating.colors` but never scheduled in `turnOrder` doesn't
  // get a hand (nothing would ever play it).
  const colorsInPlay = [...new Set(record.seating.turnOrder)];
  const pieceIds = record.pieces.map((p) => p.id);

  let gameState = initialState(colorsInPlay, pieceIds);
  const moveLog: PlayedTurn[] = [];

  for (const notation of record.moves) {
    const parsed = parseNotation(notation);

    if (parsed.kind === "pass") {
      gameState = passColor(gameState, parsed.colorIndex);
      gameState = advanceTurn(gameState, record.seating);
      moveLog.push({ kind: "pass", colorIndex: parsed.colorIndex, notation });
      continue;
    }

    // Reconstruct the footprint from shape + orientation + anchor.
    // We don't store the footprint in notation (redundant — derivable)
    // but the engine transitions want a full CandidatePlacement.
    const shape = shapes.get(parsed.pieceId);
    if (shape === undefined) {
      throw new Error(
        `replay: move references unknown piece ${parsed.pieceId}`,
      );
    }
    const orient = shape.orientations[parsed.orientation];
    if (orient === undefined) {
      throw new Error(
        `replay: piece ${parsed.pieceId} has no orientation ${parsed.orientation}`,
      );
    }

    const placement: CandidatePlacement = {
      colorIndex: parsed.colorIndex,
      pieceId: parsed.pieceId,
      orientation: parsed.orientation,
      anchor: parsed.anchor,
      footprint: translate(orient, parsed.anchor),
    };

    const wasFirst = isFirstMove(gameState, parsed.colorIndex);
    const { next, played } = applyPlacement(gameState, placement, notation);
    gameState = next;
    gameState = advanceTurn(gameState, record.seating);
    moveLog.push({ kind: "place", ...played, wasFirstMove: wasFirst });
  }

  return { record, shapes, ruleset, gameState, moveLog };
}

// ---------------------------------------------------------------------------
//  Export — inverse of load
// ---------------------------------------------------------------------------

/**
 * Serialize a running game back to a GameRecord.  The move log is
 * already notation strings, so this is just bundling config + log.
 *
 * `result` is left to the caller to compute (isGameOver on state) —
 * exporting mid-game is a valid use case (save & resume) and we don't
 * want "finished" baked into a paused game.
 */
export function exportGameRecord(
  record: GameRecord,
  moveLog: readonly PlayedTurn[],
  finished: boolean,
): GameRecord {
  return {
    ...record,
    moves: moveLog.map((m) => m.notation),
    result: finished ? "finished" : "in-progress",
    meta: {
      ...record.meta,
      createdAt: record.meta?.createdAt ?? new Date().toISOString(),
    },
  };
}

// Re-export for convenience — callers that build notation manually
// (the store) shouldn't have to import from two engine files.
export { encodePass, encodePlacement, normalize };
