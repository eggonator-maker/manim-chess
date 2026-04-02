/**
 * Immutable game state.  Every transition is a pure function returning
 * a fresh state — Zustand snapshots are cheap (reference equality) and
 * there's no "I forgot to copy before probing" class of bug.
 *
 * Board geometry, seating plan, and placement rules are NOT in
 * `GameState`.  They're immutable config, fixed for the whole game,
 * carried on the store alongside state and passed into functions that
 * need them.  Mixing mutable-per-turn and immutable-per-game into one
 * blob invites churn (every turn would copy the seating plan for no
 * reason).
 */

import type { SeatDefinition } from "../schemas";
import {
  cellKey,
  type CandidatePlacement,
  type Cell,
  type CellKey,
  type ColorIndex,
  type PieceId,
  type PlayedPlacement,
} from "./types";

// ---------------------------------------------------------------------------
//  GameState — plain data, no methods
// ---------------------------------------------------------------------------

export interface GameState {
  /** Which colour owns each filled cell.  Sparse — empty cells absent. */
  readonly occupied: ReadonlyMap<CellKey, ColorIndex>;

  /** Piece ids still in each colour's tray.  Starts full, shrinks. */
  readonly hands: ReadonlyMap<ColorIndex, ReadonlySet<PieceId>>;

  /** Index into `seating.turnOrder`.  NOT a colour index —
   *  `seating.turnOrder[turnPointer]` is the colour, and this level
   *  of indirection lets the turn order be any permutation. */
  readonly turnPointer: number;

  /** Colours that have passed and will not play again.  Once you're
   *  in this set you're out for the rest of the game — Blokus has no
   *  un-passing.  Game over when this equals the set of all colours. */
  readonly passed: ReadonlySet<ColorIndex>;

  /** How many times each colour has placed a piece.  Drives both the
   *  seat rotation (who plays this colour next?) and the first-move
   *  check (playCounts.get(c) === 0 → must cover the anchor). */
  readonly playCounts: ReadonlyMap<ColorIndex, number>;

  /** The LAST piece id each colour placed — for the monomino-last
   *  bonus.  Absent until a colour's first placement. */
  readonly lastPlaced: ReadonlyMap<ColorIndex, PieceId>;
}

// ---------------------------------------------------------------------------
//  Construction
// ---------------------------------------------------------------------------

/**
 * Fresh game: empty board, full hands, turn 0, nobody passed.
 *
 * `pieceIds` is the full catalogue — every colour starts with a copy.
 * `colors` is every colour index in play (usually `seating.turnOrder`
 * deduped, but passed explicitly so the caller controls which colours
 * get hands).
 */
export function initialState(
  colors: readonly ColorIndex[],
  pieceIds: readonly PieceId[],
): GameState {
  const hands = new Map<ColorIndex, ReadonlySet<PieceId>>();
  const playCounts = new Map<ColorIndex, number>();
  for (const c of colors) {
    hands.set(c, new Set(pieceIds));
    playCounts.set(c, 0);
  }
  return {
    occupied: new Map(),
    hands,
    turnPointer: 0,
    passed: new Set(),
    playCounts,
    lastPlaced: new Map(),
  };
}

// ---------------------------------------------------------------------------
//  Queries
// ---------------------------------------------------------------------------

/** Colour whose turn it is right now. */
export function currentColor(
  state: GameState,
  seating: SeatDefinition,
): ColorIndex {
  return seating.turnOrder[state.turnPointer]!;
}

/**
 * Which player (seat index) should play the current turn.
 *
 * Resolved from the seat rotation: colour c on its Nth occurrence is
 * played by `colorRotation[c][N mod rotation.length]`.  N is the
 * colour's playCount — how many pieces it's already placed — so the
 * FIRST time a colour comes up (playCount 0) you get rotation[0].
 *
 * This is a pure function of state + config, so it survives
 * serialization: a replayed game lands on the same player resolution
 * as the original.  The server will call an identical function to
 * decide whose POST /move to accept.
 */
export function currentPlayer(
  state: GameState,
  seating: SeatDefinition,
): number {
  const color = currentColor(state, seating);
  const rotation = seating.colorRotation[color]!;
  const n = state.playCounts.get(color) ?? 0;
  return rotation[n % rotation.length]!;
}

/** Has this colour placed anything yet?  Drives the first-move
 *  anchor check. */
export function isFirstMove(state: GameState, color: ColorIndex): boolean {
  return (state.playCounts.get(color) ?? 0) === 0;
}

/** Everyone's passed → game over. */
export function isGameOver(
  state: GameState,
  seating: SeatDefinition,
): boolean {
  // Compare against turnOrder length, not colors.length — a colour
  // defined in the palette but never scheduled to play shouldn't
  // block game-over.
  const inPlay = new Set(seating.turnOrder);
  for (const c of inPlay) if (!state.passed.has(c)) return false;
  return true;
}

// ---------------------------------------------------------------------------
//  Transitions — all pure, all return new state
// ---------------------------------------------------------------------------

/**
 * Commit a placement.  Does NOT validate — caller must have already
 * run `ruleset.isLegal()`.  Does NOT advance the turn — caller chains
 * `advanceTurn()` separately (the store bundles them into one action,
 * but keeping the engine functions atomic makes undo cleaner).
 *
 * Returns the new state and a `PlayedPlacement` for the move log.
 */
export function applyPlacement(
  state: GameState,
  placement: CandidatePlacement,
  notation: string,
): { next: GameState; played: PlayedPlacement } {
  const color = placement.colorIndex;

  // Occupy the footprint.
  const occupied = new Map(state.occupied);
  for (const cell of placement.footprint) {
    occupied.set(cellKey(cell), color);
  }

  // Remove from hand.
  const oldHand = state.hands.get(color)!;
  const newHand = new Set(oldHand);
  newHand.delete(placement.pieceId);
  const hands = new Map(state.hands);
  hands.set(color, newHand);

  // Bump play count.
  const wasFirst = (state.playCounts.get(color) ?? 0) === 0;
  const playCounts = new Map(state.playCounts);
  playCounts.set(color, (state.playCounts.get(color) ?? 0) + 1);

  // Record last-placed.
  const lastPlaced = new Map(state.lastPlaced);
  lastPlaced.set(color, placement.pieceId);

  return {
    next: {
      ...state,
      occupied,
      hands,
      playCounts,
      lastPlaced,
    },
    played: {
      ...placement,
      notation,
      wasFirstMove: wasFirst,
    },
  };
}

/**
 * Reverse one placement.
 *
 * We don't carry the full prior state in PlayedPlacement (unlike chess
 * PlayedMove which snapshots the moved piece), so `lastPlaced`
 * restoration needs the previous placement for this colour — which
 * the caller (the store) finds by walking the move log backwards.
 * Passing `priorPieceId` in keeps this function pure; `undefined`
 * means there was no prior placement (wasFirstMove should be true).
 */
export function undoPlacement(
  state: GameState,
  played: PlayedPlacement,
  priorPieceId: PieceId | undefined,
): GameState {
  const color = played.colorIndex;

  const occupied = new Map(state.occupied);
  for (const cell of played.footprint) {
    occupied.delete(cellKey(cell));
  }

  const hands = new Map(state.hands);
  const hand = new Set(state.hands.get(color)!);
  hand.add(played.pieceId);
  hands.set(color, hand);

  const playCounts = new Map(state.playCounts);
  playCounts.set(color, (state.playCounts.get(color) ?? 1) - 1);

  const lastPlaced = new Map(state.lastPlaced);
  if (priorPieceId === undefined) lastPlaced.delete(color);
  else lastPlaced.set(color, priorPieceId);

  return { ...state, occupied, hands, playCounts, lastPlaced };
}

/**
 * Mark a colour as passed.  Idempotent.  Does NOT advance the turn —
 * same separation as applyPlacement.
 */
export function passColor(state: GameState, color: ColorIndex): GameState {
  if (state.passed.has(color)) return state;
  const passed = new Set(state.passed);
  passed.add(color);
  return { ...state, passed };
}

/** Reverse a pass.  For undo. */
export function unpassColor(state: GameState, color: ColorIndex): GameState {
  if (!state.passed.has(color)) return state;
  const passed = new Set(state.passed);
  passed.delete(color);
  return { ...state, passed };
}

/**
 * Step the turn pointer to the next colour in `turnOrder` that hasn't
 * passed.  Wraps around.
 *
 * If EVERY colour has passed, returns the state unchanged — callers
 * should check `isGameOver()` first, but this makes the function total
 * so it can't loop forever on bad input.
 */
export function advanceTurn(
  state: GameState,
  seating: SeatDefinition,
): GameState {
  const order = seating.turnOrder;
  const n = order.length;

  // Bail early on game-over.  Without this check the loop below is
  // infinite (every candidate is passed).
  let allPassed = true;
  for (const c of order) if (!state.passed.has(c)) { allPassed = false; break; }
  if (allPassed) return state;

  let ptr = state.turnPointer;
  do {
    ptr = (ptr + 1) % n;
  } while (state.passed.has(order[ptr]!));

  return { ...state, turnPointer: ptr };
}

/**
 * Step the turn pointer BACKWARDS to the colour that just played
 * `color`.  For undo.  We can't just decrement because intervening
 * colours may have been (auto-)passed and skipped — we need to land
 * on the exact pointer value that would make `currentColor()` return
 * `color` again.
 *
 * Finds the nearest earlier slot in turnOrder matching `color`.
 * If `color` appears multiple times in turnOrder (unusual but legal)
 * this picks the closest one walking backwards, which is the one
 * that would have been current at placement time.
 */
export function rewindTurnTo(
  state: GameState,
  seating: SeatDefinition,
  color: ColorIndex,
): GameState {
  const order = seating.turnOrder;
  const n = order.length;
  let ptr = state.turnPointer;
  // Walk back at most n steps.  If we don't find it, the move log
  // and the turn order are out of sync — leave pointer alone rather
  // than guessing.
  for (let i = 0; i < n; i++) {
    ptr = (ptr - 1 + n) % n;
    if (order[ptr] === color) {
      return { ...state, turnPointer: ptr };
    }
  }
  return state;
}
