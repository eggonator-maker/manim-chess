/**
 * Scoring.  Pure function of state + shape sizes + config.
 *
 * Base score is negative: −(total cells of pieces you never placed).
 * A fresh Classic game starts everyone at −89 (1+2+3+3+4·5+5·12).
 * Placing pieces climbs toward zero; emptying your hand hits zero and
 * then the bonuses kick in.
 *
 * The bonuses only matter if somebody actually empties their hand.
 * In most casual games nobody does and everyone ends up at some
 * negative number — highest (closest to zero) wins.
 */

import type { ScoringConfig } from "../schemas";
import type { GameState } from "./state";
import type { ColorIndex, CompiledShape } from "./types";

export function score(
  state: GameState,
  shapes: ReadonlyMap<string, CompiledShape>,
  config: ScoringConfig,
): Map<ColorIndex, number> {
  const out = new Map<ColorIndex, number>();

  for (const [color, hand] of state.hands) {
    let unplacedCells = 0;
    for (const pieceId of hand) {
      const shape = shapes.get(pieceId);
      // Unknown piece id in hand — malformed state, skip it rather
      // than NaN-ing the whole score.  The validator should have
      // caught this at load; belt-and-braces.
      if (shape !== undefined) unplacedCells += shape.size;
    }

    let s = -unplacedCells;

    if (hand.size === 0) {
      s += config.allPlacedBonus;
      // Monomino-last bonus is gated on all-placed — you can't claim
      // "I saved the monomino for last" if you never finished.
      if (state.lastPlaced.get(color) === config.monominoId) {
        s += config.monominoLastBonus;
      }
    }

    out.set(color, s);
  }

  return out;
}

/** Convenience — who's winning?  Returns all colours tied for max. */
export function winners(scores: ReadonlyMap<ColorIndex, number>): ColorIndex[] {
  let best = -Infinity;
  const out: ColorIndex[] = [];
  for (const [color, s] of scores) {
    if (s > best) {
      best = s;
      out.length = 0;
      out.push(color);
    } else if (s === best) {
      out.push(color);
    }
  }
  return out;
}
