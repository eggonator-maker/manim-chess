/**
 * Piece movement rules that work on any BoardTopology.
 * Port of chess_engine/rules.py.
 *
 * The trick that keeps this small: every rule is expressed in terms of
 * `topology.step()` and `topology.ray()`, so wrapping (or the lack of
 * it) is handled entirely by the topology object.
 *
 * Move generation is driven by `PieceDefinition.movement[]` — a list of
 * MovementAtoms describing slide/leap primitives.  The same atom shape
 * the Python engine reads, so a custom piece defined in the ruleset
 * editor previews correctly here AND validates correctly on the server.
 * Unknown piece-type IDs (piece on the board but missing from the
 * catalog) yield no moves — safe fallback, the server will reject any
 * move the client guesses at.
 *
 * Not implemented (parity with the Python engine's own gaps):
 *   - custom conditions (`if: { type: "custom", id }`) — fail closed
 *   - captureResolution (displace / ranged) — all captures replace
 *   - compound atoms chaining atoms within one turn
 */

import type { MovementAtom, PieceDefinition } from "../schemas";
import { applyMove, pieceAt, undoMove, type GameState } from "./state";
import {
  Color,
  otherColor,
  STD_PIECES,
  type CandidateMove,
  type Piece,
  type PieceTypeId,
  type Square,
} from "./types";

// ---------------------------------------------------------------------------
//  Helpers
// ---------------------------------------------------------------------------

type Delta = readonly [number, number];

/** Rotate an atom vector by a piece's facing.  Identity for the
 *  canonical white facing (0, +1); 180° flip for black's (0, −1).
 *  The general form handles diagonal facings (e.g. a Möbius pawn
 *  that wrapped once) via a 2D rotation where `facing` is the
 *  image of the (0, +1) unit vector. */
function orient(vec: Delta, facing: Delta): Delta {
  const [df, dr] = vec;
  const [fx, fy] = facing;
  // (0,1) → (0,1):  df·1 + dr·0, −df·0 + dr·1  = (df, dr)        ✓ identity
  // (0,-1) → flip:  df·(−1)+dr·0, −df·0+dr·(−1) = (−df, −dr)     ✓ 180°
  return [df * fy + dr * fx, -df * fx + dr * fy] as const;
}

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
  private readonly pieceDefs: Map<PieceTypeId, PieceDefinition>;
  private readonly rangeOverrides: Record<PieceTypeId, number>;
  private readonly disabled: Set<PieceTypeId>;
  /** pieceTypeId → isRoyal.  Populated from the piece catalog so we
   *  don't hardcode "K" as the only royal piece. */
  private readonly royalIds: Set<PieceTypeId>;

  constructor(pieceCatalog: PieceDefinition[], opts: RuleSetOptions = {}) {
    this.pieceDefs = new Map(pieceCatalog.map((p) => [p.id, p]));
    this.rangeOverrides = opts.sliderRangeOverrides ?? {};
    this.disabled = opts.disabledPieces ?? new Set();
    this.royalIds = new Set(
      pieceCatalog.filter((p) => p.isRoyal).map((p) => p.id),
    );
    // Fallback: if nobody's royal, treat K as royal so vanilla games
    // constructed without an explicit catalog still work.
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
   * The bishop case has a topology wrinkle.  On a flat board a
   * bishop's (f+r) parity is invariant — each (±1,±1) step changes
   * f+r by 0 or ±2.  But on a periodic axis, WRAPPING adds the
   * period: step off file 0 of an n-file cylinder and you land on
   * file n-1, a displacement of n (not -1).  If n is ODD, that wrap
   * flips (f+r) mod 2.  A bishop on an odd-circumference torus can
   * reach both colours — so same-colour bishops aren't a dead
   * position there.
   *
   * This check is hardcoded to standard N / B piece IDs — a fairy
   * piece whose atoms happen to be knight-equivalent won't trip it.
   * That's fine: it's a conservative draw shortcut, not a rules
   * requirement, and the server is authoritative anyway.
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

    // K+N vs K.
    if (knights === 1 && bishopParities.length === 0) return true;

    // All-bishops-same-colour — only valid if every periodic axis
    // has an even period (otherwise wrapping breaks colour-locking).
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
  //  Pseudo-legal generation — driven by PieceDefinition.movement[]
  // ===================================================================

  private *_pseudoFrom(
    state: GameState,
    sq: Square,
    piece: Piece,
  ): Generator<CandidateMove> {
    if (this.disabled.has(piece.typeId)) return;
    const pdef = this.pieceDefs.get(piece.typeId);
    if (pdef === undefined) return; // unknown piece — no moves

    const oriented = pdef.orientation === "forward";

    // Precompute promotion target rank + options (null if this piece
    // doesn't promote).
    const [promoRank, promoOpts] = this._promotionRank(state, piece, pdef);

    for (const atom of pdef.movement) {
      for (const raw of this._genAtom(state, sq, piece, atom, oriented)) {
        if (promoOpts !== null && raw.destination[1] === promoRank) {
          // Promotion fan-out: one candidate per option.
          for (const opt of promoOpts) {
            yield { ...raw, promotion: opt };
          }
        } else {
          yield raw;
        }
      }
    }
  }

  private *_pseudoAll(
    state: GameState,
    color: Color,
  ): Generator<CandidateMove> {
    // Snapshot before iterating — state is immutable so this is
    // belt-and-braces, but matches the Python pattern.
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

  // -------------------------------------------------------------------
  //  Single-atom interpreter
  // -------------------------------------------------------------------

  private *_genAtom(
    state: GameState,
    sq: Square,
    piece: Piece,
    atom: MovementAtom,
    oriented: boolean,
  ): Generator<CandidateMove> {
    // --- condition gate ----------------------------------------------
    const cond = atom.if;
    if (cond !== undefined) {
      switch (cond.type) {
        case "initialPosition":
          if (piece.hasMoved) return;
          break;
        case "rank":
          if (sq[1] !== cond.value) return;
          break;
        case "custom":
        default:
          // Fail closed — this code doesn't know that condition, so
          // the atom is never active.  Server still has final say.
          return;
      }
    }

    // --- orient vectors ---------------------------------------------
    // For "forward" pieces (pawns), atom vectors are written in the
    // piece's own frame where (0, +1) means "forward".  Rotate them
    // into board coords via the piece's facing vector.
    const face = piece.facing;
    const vecs: Delta[] = oriented
      ? atom.vectors.map((v) => orient(v, face))
      : atom.vectors;

    // --- requiresEmpty gate -----------------------------------------
    // Same orientation treatment.  All listed offsets must land
    // on-board AND be empty or the whole atom is suppressed.
    if (atom.requiresEmpty !== undefined) {
      const req: Delta[] = oriented
        ? atom.requiresEmpty.map((v) => orient(v, face))
        : atom.requiresEmpty;
      for (const [df, dr] of req) {
        const chk = state.topology.step(sq, df, dr);
        if (chk === null || pieceAt(state, chk) !== null) return;
      }
    }

    // --- dispatch ----------------------------------------------------
    const canMove = atom.can.includes("move");
    const canCapture = atom.can.includes("capture");
    if (atom.kind === "slide") {
      yield* this._slide(
        state, sq, piece, vecs, atom.range ?? null, canMove, canCapture,
      );
    } else {
      yield* this._leap(state, sq, piece, vecs, canMove, canCapture);
    }
  }

  /** Slide along each direction: walk the ray, emit quiet moves until
   *  a blocker, emit a capture if the blocker is enemy.  Respects
   *  both the atom's own `range` and any board-level override for
   *  this piece type (override wins — that's how "short-range queen
   *  on a small board" works). */
  private *_slide(
    state: GameState,
    sq: Square,
    piece: Piece,
    vecs: Delta[],
    atomRange: number | null,
    canMove: boolean,
    canCapture: boolean,
  ): Generator<CandidateMove> {
    const topo = state.topology;
    // Board override beats atom's own range.
    const over = this.rangeOverrides[piece.typeId];
    const limit = over !== undefined ? over : atomRange;
    for (const [df, dr] of vecs) {
      for (const dst of topo.ray(sq, df, dr, limit)) {
        const occ = pieceAt(state, dst);
        if (occ === null) {
          if (canMove) {
            yield { origin: sq, destination: dst, piece, capture: null, promotion: null };
          }
          // quiet square — ray continues regardless of canMove
        } else {
          if (occ.color !== piece.color && canCapture) {
            yield { origin: sq, destination: dst, piece, capture: occ, promotion: null };
          }
          break; // blocked — ray stops
        }
      }
    }
  }

  /** Fixed-offset jump (knight, king, fairy leapers). */
  private *_leap(
    state: GameState,
    sq: Square,
    piece: Piece,
    vecs: Delta[],
    canMove: boolean,
    canCapture: boolean,
  ): Generator<CandidateMove> {
    const topo = state.topology;
    for (const [df, dr] of vecs) {
      const dst = topo.step(sq, df, dr);
      if (dst === null) continue;
      const occ = pieceAt(state, dst);
      if (occ === null) {
        if (canMove) {
          yield { origin: sq, destination: dst, piece, capture: null, promotion: null };
        }
      } else if (occ.color !== piece.color && canCapture) {
        yield { origin: sq, destination: dst, piece, capture: occ, promotion: null };
      }
    }
  }

  // -------------------------------------------------------------------
  //  Promotion
  // -------------------------------------------------------------------

  /** Resolve a piece's promotion rank.  Returns `[rank, options]`, or
   *  `[null, null]` if this piece never promotes in this position.
   *
   *  `rank: "last"` means "the last rank in the facing direction" —
   *  which doesn't exist on a periodic rank axis (torus), so pawns on
   *  a torus don't promote. */
  private _promotionRank(
    state: GameState,
    piece: Piece,
    pdef: PieceDefinition,
  ): [number | null, PieceTypeId[] | null] {
    const promo = pdef.promotion;
    if (promo === undefined) return [null, null];

    if (promo.rank === "last") {
      if (state.topology.periodic[1]) return [null, null]; // no rank boundary
      const fy = piece.facing[1];
      if (fy > 0) return [state.topology.nr - 1, promo.options];
      if (fy < 0) return [0, promo.options];
      return [null, null]; // facing sideways — can't reach a "last" rank
    }

    // Numeric rank — absolute, not faced.
    return [promo.rank, promo.options];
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

  /** Would playing `c` leave the mover's own king in check?  State is
   *  immutable so this is just "play → probe → discard". */
  private _leavesInCheck(state: GameState, c: CandidateMove): boolean {
    const mover = c.piece.color;
    const { next } = applyMove(state, c.origin, c.destination, c.promotion);
    const king = this._findRoyal(next, mover);
    if (king === null) return false; // no king → can't be in check
    return this._attacks(next, otherColor(mover), king);
  }
}

// Re-export undoMove so the store can import everything rules-related
// from one place.
export { undoMove };
