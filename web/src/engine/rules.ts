/**
 * Piece movement rules that work on any BoardTopology.
 * Port of manim_chess/rules.py.
 *
 * The trick that keeps this small: every rule is expressed in terms of
 * `topology.step()` and `topology.ray()`, so wrapping (or the lack of
 * it) is handled entirely by the topology object.
 *
 * MVP scope: the six standard piece generators are HARDCODED (a switch
 * on `piece.typeId`).  The expressive JSON-driven generator that
 * interprets `PieceDefinition.movement[]` is a v2 task — the schema is
 * designed for it, but this file doesn't read it yet.  Unknown
 * pieceTypeIds get an empty move list (they stay put).
 *
 * `RuleSet` *does* read `PieceDefinition` for the `isRoyal` flag, so
 * check/mate works even with a non-standard royal piece.
 */

import type { PieceDefinition } from "../schemas";
import { applyMove, pieceAt, undoMove, type GameState } from "./state";
import {
  Color,
  otherColor,
  STD_PIECES,
  sqKey,
  type CandidateMove,
  type Piece,
  type PieceTypeId,
  type Square,
} from "./types";

// ---------------------------------------------------------------------------
//  Direction tables — straight from rules.py
// ---------------------------------------------------------------------------

type Delta = readonly [number, number];

const ORTHO: Delta[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const DIAG: Delta[] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
const KNIGHT: Delta[] = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];
const KING: Delta[] = [...ORTHO, ...DIAG];

// ---------------------------------------------------------------------------
//  RuleSet
// ---------------------------------------------------------------------------

export type GameOverReason = "checkmate" | "stalemate" | "insufficient-material";

export interface RuleSetOptions {
  /** pieceTypeId → max steps for slide atoms.  See BoardDefinition. */
  sliderRangeOverrides?: Record<PieceTypeId, number>;
  /** pieceTypeIds whose move generator is suppressed. */
  disabledPieces?: Set<PieceTypeId>;
}

export class RuleSet {
  private readonly rangeOverrides: Record<PieceTypeId, number>;
  private readonly disabled: Set<PieceTypeId>;
  /** pieceTypeId → isRoyal.  Populated from the piece catalog so we
   *  don't hardcode "K" as the only royal piece. */
  private readonly royalIds: Set<PieceTypeId>;

  constructor(pieceCatalog: PieceDefinition[], opts: RuleSetOptions = {}) {
    this.rangeOverrides = opts.sliderRangeOverrides ?? {};
    this.disabled = opts.disabledPieces ?? new Set();
    this.royalIds = new Set(
      pieceCatalog.filter((p) => p.isRoyal).map((p) => p.id),
    );
    // Fallback: if nobody's royal, treat K as royal so vanilla games
    // without an explicit piece catalog still work.
    if (this.royalIds.size === 0) this.royalIds.add(STD_PIECES.KING);
  }

  // ===================================================================
  //  Public API
  // ===================================================================

  /** All strictly-legal moves for the piece on `sq`. */
  movesFrom(state: GameState, sq: Square): CandidateMove[] {
    const piece = pieceAt(state, sq);
    if (!piece || piece.color !== state.turn) return [];
    const pseudo = [...this._pseudoFrom(state, sq, piece)];
    return pseudo.filter((c) => !this._leavesInCheck(state, c));
  }

  /** All strictly-legal moves for the side to move. */
  legalMoves(state: GameState): CandidateMove[] {
    const pseudo = [...this._pseudoAll(state, state.turn)];
    return pseudo.filter((c) => !this._leavesInCheck(state, c));
  }

  /** Is `color`'s (default: side-to-move's) king under attack?
   *  Topology-agnostic: attack is defined purely via the pseudo-legal
   *  generators, so a rook delivering check by wrapping around a
   *  cylinder seam is detected the same way as one attacking along
   *  an open file on a flat board. */
  isInCheck(state: GameState, color: Color = state.turn): boolean {
    const king = this._findRoyal(state, color);
    if (king === null) return false;
    return this._attacks(state, otherColor(color), king);
  }

  /** Terminal-position reason, or null if play continues.
   *  Insufficient-material check runs FIRST — it's O(pieces) vs.
   *  O(pieces × rays) for full move enumeration, and more
   *  importantly a K-vs-K position HAS legal moves (both kings
   *  shuffle indefinitely) so the `legalMoves > 0` guard would
   *  never let us reach it. */
  gameOver(state: GameState): GameOverReason | null {
    if (this._insufficientMaterial(state)) return "insufficient-material";
    if (this.legalMoves(state).length > 0) return null;
    return this.isInCheck(state) ? "checkmate" : "stalemate";
  }

  /**
   * FIDE art. 5.2.2 "dead position" — neither side can POSSIBLY
   * deliver checkmate, regardless of play.  This is a strict subset
   * of drawn positions: K+R vs K+R is a dead draw in practice but
   * mate sequences exist, so it's NOT insufficient material.
   *
   * The conservative cases (false positive = incorrectly called dead
   * = bad; false negative = plays on a bit longer = fine):
   *
   *   K vs K           — trivially dead
   *   K+N vs K         — lone knight controls ≤8 squares, can never
   *                       cover all king escapes while giving check;
   *                       holds on any topology with min dim ≥ 4
   *   K+B… vs K+B…     — any number of bishops, ALL on the same
   *                       square-colour.  The bishops can never cover
   *                       the other colour → defending king always
   *                       has a flight square.
   *
   * Deliberately NOT claimed dead (helpmates exist, FIDE agrees):
   *   K+N vs K+N, K+N+N vs K, K+B vs K+B on opposite colours,
   *   K+B vs K+N.
   *
   * The bishop case has a topology wrinkle.  On a flat board a
   * bishop's (f+r) parity is invariant — each (±1,±1) step changes
   * f+r by 0 or ±2.  But on a periodic axis, WRAPPING adds the
   * period: step off file 0 of an n-file cylinder and you land on
   * file n-1, a displacement of n (not -1).  If n is ODD, that wrap
   * flips (f+r) mod 2.  A bishop on an odd-circumference torus can
   * reach both colours — so same-colour bishops aren't a dead
   * position there.
   *
   * Anything not explicitly K/B/N is treated as mating material —
   * conservative, and the right answer for pawns/rooks/queens and
   * any fairy piece we haven't taught this check about.
   */
  private _insufficientMaterial(state: GameState): boolean {
    let knights = 0;
    const bishopParities: number[] = [];

    for (const [key, p] of state.pieces) {
      if (this.royalIds.has(p.typeId)) continue;
      if (p.typeId === STD_PIECES.KNIGHT) {
        knights++;
      } else if (p.typeId === STD_PIECES.BISHOP) {
        const [f, r] = key.split(",").map(Number) as [number, number];
        bishopParities.push((f + r) & 1);
      } else {
        // Pawn, rook, queen, or a fairy piece we don't recognise.
        // A pawn might yet promote; a rook or queen can mate with
        // king support; an unknown piece is unknown.  Bail.
        return false;
      }
    }

    // K vs K.
    if (knights === 0 && bishopParities.length === 0) return true;

    // K+N vs K (the lone knight on either side — we don't track
    // ownership because it doesn't matter: one knight total can't
    // mate regardless of who holds it).
    if (knights === 1 && bishopParities.length === 0) return true;

    // All-bishops-same-colour.  Only valid if the topology actually
    // PRESERVES bishop colour — i.e., every periodic axis has an
    // even period.  (Non-periodic axes trivially preserve parity
    // because the bishop can't wrap them at all.)
    if (knights === 0 && bishopParities.length > 0) {
      const topo = state.topology;
      const colourLocked =
        !(topo.periodic[0] && topo.nf % 2 === 1) &&
        !(topo.periodic[1] && topo.nr % 2 === 1);
      if (colourLocked) {
        const first = bishopParities[0]!;
        if (bishopParities.every((p) => p === first)) return true;
      }
    }

    return false;
  }

  // ===================================================================
  //  Pseudo-legal generation (mechanically-reachable, no check filter)
  // ===================================================================

  private *_pseudoFrom(
    state: GameState,
    sq: Square,
    piece: Piece,
  ): Generator<CandidateMove> {
    if (this.disabled.has(piece.typeId)) return;
    switch (piece.typeId) {
      case STD_PIECES.PAWN:
        yield* this._genPawn(state, sq, piece);
        break;
      case STD_PIECES.KNIGHT:
        yield* this._hop(state, sq, piece, KNIGHT);
        break;
      case STD_PIECES.BISHOP:
        yield* this._slide(state, sq, piece, DIAG);
        break;
      case STD_PIECES.ROOK:
        yield* this._slide(state, sq, piece, ORTHO);
        break;
      case STD_PIECES.QUEEN:
        yield* this._slide(state, sq, piece, [...ORTHO, ...DIAG]);
        break;
      case STD_PIECES.KING:
        yield* this._hop(state, sq, piece, KING);
        break;
      default:
        // Unknown piece type — no generated moves.  The JSON-driven
        // interpreter for PieceDefinition.movement[] goes here in v2.
        return;
    }
  }

  private *_pseudoAll(
    state: GameState,
    color: Color,
  ): Generator<CandidateMove> {
    // Snapshot the roster before iterating — callers (the legality
    // filter) mutate via applyMove/undoMove between yields.  Since
    // our state is immutable this is less critical than in the Python
    // version, but it's still the correct pattern.
    const roster: Array<[Square, Piece]> = [];
    for (const [key, p] of state.pieces) {
      if (p.color === color) {
        const [f, r] = key.split(",").map(Number) as [number, number];
        roster.push([[f, r], p]);
      }
    }
    for (const [sq, piece] of roster) {
      yield* this._pseudoFrom(state, sq, piece);
    }
  }

  // ===================================================================
  //  King safety
  // ===================================================================

  private _findRoyal(state: GameState, color: Color): Square | null {
    for (const [key, p] of state.pieces) {
      if (p.color === color && this.royalIds.has(p.typeId)) {
        const [f, r] = key.split(",").map(Number) as [number, number];
        return [f, r];
      }
    }
    return null;
  }

  private _attacks(state: GameState, by: Color, target: Square): boolean {
    for (const c of this._pseudoAll(state, by)) {
      if (c.destination[0] === target[0] && c.destination[1] === target[1]) {
        return true;
      }
    }
    return false;
  }

  /** Would playing `c` leave the mover's own king in check?
   *  Play → probe → undo.  Because state is immutable here (unlike the
   *  Python version) this is actually just "play → probe" — we throw
   *  the probe state away. */
  private _leavesInCheck(state: GameState, c: CandidateMove): boolean {
    const mover = c.piece.color;
    const { next } = applyMove(state, c.origin, c.destination, c.promotion);
    const king = this._findRoyal(next, mover);
    if (king === null) return false; // no king → can't be in check
    return this._attacks(next, otherColor(mover), king);
  }

  // ===================================================================
  //  Movement helpers — the two primitives everything is built from
  // ===================================================================

  /** Yield sliding moves along each direction: walk the ray, stop at
   *  the first blocker, capture if enemy. */
  private *_slide(
    state: GameState,
    sq: Square,
    piece: Piece,
    directions: Delta[],
  ): Generator<CandidateMove> {
    const topo = state.topology;
    const limit = this.rangeOverrides[piece.typeId] ?? null;
    for (const [df, dr] of directions) {
      for (const dst of topo.ray(sq, df, dr, limit)) {
        const occ = pieceAt(state, dst);
        if (occ === null) {
          yield {
            origin: sq,
            destination: dst,
            piece,
            capture: null,
            promotion: null,
          };
        } else {
          if (occ.color !== piece.color) {
            yield {
              origin: sq,
              destination: dst,
              piece,
              capture: occ,
              promotion: null,
            };
          }
          break;
        }
      }
    }
  }

  /** Yield fixed-offset hops (knight, king). */
  private *_hop(
    state: GameState,
    sq: Square,
    piece: Piece,
    deltas: Delta[],
  ): Generator<CandidateMove> {
    const topo = state.topology;
    for (const [df, dr] of deltas) {
      const dst = topo.step(sq, df, dr);
      if (dst === null) continue;
      const occ = pieceAt(state, dst);
      if (occ === null) {
        yield {
          origin: sq,
          destination: dst,
          piece,
          capture: null,
          promotion: null,
        };
      } else if (occ.color !== piece.color) {
        yield {
          origin: sq,
          destination: dst,
          piece,
          capture: occ,
          promotion: null,
        };
      }
    }
  }

  // ===================================================================
  //  Pawn — the one asymmetric piece
  // ===================================================================

  /**
   * Pawns are the only directional piece.  "Forward" is the piece's
   * `facing` vector — which defaults to (0, +1) for white and (0, −1)
   * for black but can be overridden per-piece in the position JSON
   * (needed on a Möbius strip where a pawn that wraps once comes back
   * facing the other way).
   *
   * Promotion fires on the "last rank in the forward direction" —
   * which is a no-op on a torus (no rank boundary), exactly matching
   * the Python behaviour.
   */
  private *_genPawn(
    state: GameState,
    sq: Square,
    piece: Piece,
  ): Generator<CandidateMove> {
    const topo = state.topology;
    const [fdf, fdr] = piece.facing; // forward vector in board coords

    // Promotion rank: last rank in the facing direction, but only on
    // a non-periodic rank axis.  We resolve "last" by looking at the
    // rank component of the facing vector — (0, +1) → rank nr-1,
    // (0, -1) → rank 0.  This is the height axis regardless of board
    // width; on a 6×12 board a white pawn promotes on rank 11.
    const promoRank = !topo.periodic[1]
      ? fdr > 0
        ? topo.nr - 1
        : fdr < 0
          ? 0
          : -1 // facing sideways → never promotes
      : -1; // periodic rank axis → never promotes

    const maybePromote = function* (
      dst: Square,
      cap: Piece | null,
    ): Generator<CandidateMove> {
      if (dst[1] === promoRank) {
        for (const pt of [
          STD_PIECES.QUEEN,
          STD_PIECES.ROOK,
          STD_PIECES.BISHOP,
          STD_PIECES.KNIGHT,
        ]) {
          yield {
            origin: sq,
            destination: dst,
            piece,
            capture: cap,
            promotion: pt,
          };
        }
      } else {
        yield {
          origin: sq,
          destination: dst,
          piece,
          capture: cap,
          promotion: null,
        };
      }
    };

    // --- single push (move-only) ------------------------------------
    const one = topo.step(sq, fdf, fdr);
    if (one !== null && pieceAt(state, one) === null) {
      yield* maybePromote(one, null);

      // --- double push (move-only, gated on !hasMoved, path clear) --
      if (!piece.hasMoved) {
        const two = topo.step(one, fdf, fdr);
        if (two !== null && pieceAt(state, two) === null) {
          yield {
            origin: sq,
            destination: two,
            piece,
            capture: null,
            promotion: null,
          };
        }
      }
    }

    // --- diagonal captures (capture-only) ---------------------------
    // "Diagonal" in the pawn's local frame means ±1 on the file axis
    // relative to forward.  For the standard facings ((0,±1)) the file
    // axis IS the board file axis, so the local right vector is
    // trivially (±1, 0) and the diagonals are (±1, facing_rank).
    // Exotic diagonal-facing pawns would need a proper 2D rotation
    // here — v2.
    for (const sideStep of [-1, 1]) {
      const capSq = topo.step(sq, sideStep, fdr);
      if (capSq === null) continue;
      const tgt = pieceAt(state, capSq);
      if (tgt !== null && tgt.color !== piece.color) {
        yield* maybePromote(capSq, tgt);
      }
    }
  }
}

// Re-export undoMove so the store can import everything rules-related
// from one place.
export { undoMove };
