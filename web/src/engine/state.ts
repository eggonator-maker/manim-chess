/**
 * Minimal, topology-agnostic game state.  Port of manim_chess/state.py.
 *
 * Deliberate change from the Python: `GameState` is a **plain immutable
 * object**, and `applyMove` / `undoMove` are **pure functions** that
 * return new states.  This makes Zustand snapshots trivially cheap
 * (reference equality) and removes a whole class of "I forgot to
 * `.copy()` before probing" bugs.
 */

import type { BoardTopology } from "./topology";
import {
  Color,
  otherColor,
  STD_PIECES,
  sqKey,
  type Piece,
  type PieceTypeId,
  type PlayedMove,
  type Square,
  type SquareKey,
} from "./types";
import { moveToUci } from "./notation";
import type { PositionDefinition } from "../schemas";

// ---------------------------------------------------------------------------
//  GameState — plain data, no methods
// ---------------------------------------------------------------------------

/**
 * Sparse dict of occupied squares → piece.  Keyed by `sqKey(sq)` because
 * JS Map-with-tuple-keys doesn't use value equality.
 */
export interface GameState {
  /** Topology is shared by reference — it's immutable and method-only. */
  readonly topology: BoardTopology;
  readonly pieces: ReadonlyMap<SquareKey, Piece>;
  readonly turn: Color;
}

export function pieceAt(state: GameState, sq: Square): Piece | null {
  return state.pieces.get(sqKey(sq)) ?? null;
}

// ---------------------------------------------------------------------------
//  Construction
// ---------------------------------------------------------------------------

/** Build an empty state. */
export function emptyState(topology: BoardTopology): GameState {
  return { topology, pieces: new Map(), turn: Color.WHITE };
}

/**
 * Build a state from a PositionDefinition (the JSON import path).
 * Every placement carries its own `facing` so Möbius pawns work.
 */
export function stateFromPosition(
  topology: BoardTopology,
  pos: PositionDefinition,
): GameState {
  const pieces = new Map<SquareKey, Piece>();
  for (const pl of pos.placements) {
    const color = pl.color === "white" ? Color.WHITE : Color.BLACK;
    const facing =
      pl.facing ?? (color === Color.WHITE ? [0, 1] : ([0, -1] as const));
    pieces.set(sqKey(pl.square), {
      color,
      typeId: pl.pieceTypeId,
      facing: [facing[0], facing[1]],
      hasMoved: pl.hasMoved ?? false,
    });
  }
  return {
    topology,
    pieces,
    turn: pos.turn === "white" ? Color.WHITE : Color.BLACK,
  };
}

/**
 * Generate the standard army for an nf×nr board.  Port of
 * `GameState._place_standard_army`.
 *
 * The two axes are independent: `nf` controls how many pieces are on
 * each back rank (extra files → knight padding), `nr` controls where
 * the black army sits.  A 6×12 board has six pieces on row 0 and six
 * on row 11, with eight empty ranks between the pawn lines.
 */
export function standardStartPosition(
  nf: number,
  nr: number = nf,
): PositionDefinition {
  let back: PieceTypeId[] = [
    STD_PIECES.ROOK,
    STD_PIECES.KNIGHT,
    STD_PIECES.BISHOP,
    STD_PIECES.QUEEN,
    STD_PIECES.KING,
    STD_PIECES.BISHOP,
    STD_PIECES.KNIGHT,
    STD_PIECES.ROOK,
  ];
  if (nf < back.length) back = back.slice(0, nf);
  else while (back.length < nf) back.push(STD_PIECES.KNIGHT);

  const placements: PositionDefinition["placements"] = [];
  const drop = (
    color: "white" | "black",
    backRank: number,
    pawnRank: number,
  ) => {
    for (let f = 0; f < nf; f++) {
      placements.push({
        square: [f, backRank],
        pieceTypeId: back[f]!,
        color,
      });
      placements.push({
        square: [f, pawnRank],
        pieceTypeId: STD_PIECES.PAWN,
        color,
      });
    }
  };
  drop("white", 0, 1);
  drop("black", nr - 1, nr - 2);
  return { turn: "white", placements };
}

// ---------------------------------------------------------------------------
//  Mutation — pure functions that return new states
// ---------------------------------------------------------------------------

/**
 * Play a half-move.  Caller is responsible for legality.
 *
 * Returns both the next state and a PlayedMove (undo record).  The
 * PlayedMove carries the *pre-move* piece so undo can restore
 * hasMoved=false and un-promote.
 */
export function applyMove(
  state: GameState,
  origin: Square,
  destination: Square,
  promotion: PieceTypeId | null = null,
): { next: GameState; played: PlayedMove } {
  const oKey = sqKey(origin);
  const dKey = sqKey(destination);

  const moved = state.pieces.get(oKey);
  if (!moved) {
    throw new Error(`applyMove: no piece at ${oKey}`);
  }
  const captured = state.pieces.get(dKey) ?? null;

  // The piece as placed on `destination`: hasMoved becomes true,
  // typeId is swapped if promoting.
  const placed: Piece = {
    color: moved.color,
    typeId: promotion ?? moved.typeId,
    facing: moved.facing,
    hasMoved: true,
  };

  const nextPieces = new Map(state.pieces);
  nextPieces.delete(oKey);
  nextPieces.set(dKey, placed);

  const played: PlayedMove = {
    origin,
    destination,
    moved, // the *original* piece, pre-mutation
    captured,
    promotedFrom: promotion ? moved.typeId : null,
    uci: moveToUci(origin, destination, promotion),
  };

  return {
    next: {
      topology: state.topology,
      pieces: nextPieces,
      turn: otherColor(state.turn),
    },
    played,
  };
}

/**
 * Reverse one `applyMove`.  Because we stored the pre-move piece
 * verbatim in `PlayedMove.moved`, this is trivial: put it back on
 * origin, restore the capture victim (if any) on destination.
 */
export function undoMove(state: GameState, played: PlayedMove): GameState {
  const oKey = sqKey(played.origin);
  const dKey = sqKey(played.destination);

  const nextPieces = new Map(state.pieces);
  nextPieces.delete(dKey);
  nextPieces.set(oKey, played.moved);
  if (played.captured) {
    nextPieces.set(dKey, played.captured);
  }

  return {
    topology: state.topology,
    pieces: nextPieces,
    turn: otherColor(state.turn),
  };
}
