/**
 * Placement legality.
 *
 * `isLegal()` is the hot path — it runs on every mouse-hover while a
 * piece is selected — so it's structured to fail fast.  Checks are
 * ordered by cost and by usefulness of the error message: bounds
 * first (cheapest, catches cursor at edge of board), then overlap
 * (one Map lookup per cell), then the adjacency walk (touches up to
 * 8 neighbours per footprint cell).
 *
 * On failure, `conflicts` carries the cells the UI should highlight.
 * Crucially for the teaching case ("forbidden-contact"), these are
 * the cells ON THE BOARD that cause the violation — your existing
 * piece that you're illegally edge-touching — not the ghost footprint.
 * The ghost is already red; the pulse on the offending neighbour is
 * what explains WHY it's red.
 */

import type { AdjacencyRule, BoardDefinition, ContactKind } from "../schemas";
import type { GameState } from "./state";
import {
  cellKey,
  translate,
  type CandidatePlacement,
  type Cell,
  type ColorIndex,
  type CompiledShape,
} from "./types";

// ---------------------------------------------------------------------------
//  Result types
// ---------------------------------------------------------------------------

export type LegalityFailure =
  | "out-of-bounds"        // conflicts = footprint cells that fall off the board
  | "overlaps"             // conflicts = footprint cells that hit occupied squares
  | "missing-anchor"       // conflicts = [the anchor cell you must cover]
  | "no-required-contact"  // conflicts = [] — you're floating, nothing to blame
  | "forbidden-contact";   // conflicts = board cells you're illegally touching

export type LegalityResult =
  | { ok: true }
  | { ok: false; reason: LegalityFailure; conflicts: Cell[] };

// Neighbour offsets, split by contact kind.  Edges are the 4
// orthogonals; corners are the 4 diagonals.  We keep them separate
// so the classification loop doesn't need to re-derive "is this
// neighbour an edge or a corner?" from the offset magnitude.
const EDGE_OFFSETS: readonly Cell[] = [[1,0],[-1,0],[0,1],[0,-1]];
const CORNER_OFFSETS: readonly Cell[] = [[1,1],[1,-1],[-1,1],[-1,-1]];

// ---------------------------------------------------------------------------
//  RuleSet
// ---------------------------------------------------------------------------

export class RuleSet {
  private readonly rules: readonly AdjacencyRule[];
  private readonly board: BoardDefinition;
  /** colorIndex → anchor cell.  Precomputed from board.anchors. */
  private readonly anchors: Map<ColorIndex, Cell>;

  constructor(rules: readonly AdjacencyRule[], board: BoardDefinition) {
    this.rules = rules;
    this.board = board;
    this.anchors = new Map();
    for (const a of board.anchors) {
      this.anchors.set(a.colorIndex, a.cell);
    }
  }

  anchorFor(color: ColorIndex): Cell | undefined {
    return this.anchors.get(color);
  }

  // -------------------------------------------------------------------------
  //  Core legality check
  // -------------------------------------------------------------------------

  /**
   * Is this placement legal?
   *
   * `isFirstMove` is passed in rather than derived from state because
   * the caller (store) already knows it, and deriving here would mean
   * passing the play-count map through.  Keeping the signature narrow
   * makes this function easier to test.
   *
   * Check order matters — first failure wins.  "overlaps" is more
   * useful feedback than "forbidden-contact" when both are true
   * (you're sitting on top of someone, fix that first), so it runs
   * earlier.
   */
  isLegal(
    state: GameState,
    placement: CandidatePlacement,
    isFirstMove: boolean,
  ): LegalityResult {
    const { footprint, colorIndex } = placement;
    const { width, height } = this.board;

    // --- 1. bounds ---
    const oob: Cell[] = [];
    for (const [c, r] of footprint) {
      if (c < 0 || c >= width || r < 0 || r >= height) oob.push([c, r]);
    }
    if (oob.length > 0) {
      return { ok: false, reason: "out-of-bounds", conflicts: oob };
    }

    // --- 2. occupancy ---
    const clashes: Cell[] = [];
    for (const cell of footprint) {
      if (state.occupied.has(cellKey(cell))) clashes.push(cell);
    }
    if (clashes.length > 0) {
      return { ok: false, reason: "overlaps", conflicts: clashes };
    }

    // --- 3. first-move anchor (short-circuits adjacency rules) ---
    if (isFirstMove) {
      const anchor = this.anchors.get(colorIndex);
      if (anchor === undefined) {
        // Colour has no anchor — variant misconfigured.  Fail closed
        // rather than allowing free placement anywhere; the editor
        // validator should have caught this at save time.
        return { ok: false, reason: "missing-anchor", conflicts: [] };
      }
      const covers = footprint.some(
        (c) => c[0] === anchor[0] && c[1] === anchor[1],
      );
      if (!covers) {
        return { ok: false, reason: "missing-anchor", conflicts: [anchor] };
      }
      // First move doesn't need corner contact — there's nothing to
      // touch yet.  But it DOES still need to obey any `forbidden`
      // rules scoped to other-colour pieces (unusual, but if a
      // variant forbids edge-touching opponents you shouldn't be
      // able to violate that on move one just because it's move
      // one).  So: fall through to step 4, but skip any `required`
      // checks by passing a flag.
      return this.checkAdjacency(state, footprint, colorIndex, /*first*/ true);
    }

    // --- 4. adjacency rules ---
    return this.checkAdjacency(state, footprint, colorIndex, /*first*/ false);
  }

  /**
   * Walk the footprint's neighbourhood, classify every contact, then
   * evaluate each rule.
   *
   * Contacts are classified as (scope × kind):
   *   sameEdge    — footprint cell orthogonally adjacent to same-colour
   *   sameCorner  — footprint cell diagonally adjacent to same-colour
   *   otherEdge   — footprint cell orthogonally adjacent to other-colour
   *   otherCorner — footprint cell diagonally adjacent to other-colour
   *
   * One wrinkle: a footprint cell's neighbours include OTHER
   * footprint cells.  Those don't count — the piece touching itself
   * isn't a rule-relevant contact.  We skip them by checking against
   * the footprint Set before classifying.
   *
   * Another wrinkle: corner-vs-edge priority.  If a neighbour cell is
   * BOTH edge-adjacent and corner-adjacent to the footprint (possible
   * when the footprint has a concavity — an L-piece's inside corner),
   * we classify it by the STRONGEST contact, which is edge.  So a
   * neighbour that hits both buckets only appears in the edge bucket.
   * This matches player intuition: "no edge-touching" means no edge
   * touching, full stop.
   */
  private checkAdjacency(
    state: GameState,
    footprint: ReadonlyArray<Cell>,
    colorIndex: ColorIndex,
    isFirstMove: boolean,
  ): LegalityResult {
    const footSet = new Set(footprint.map(cellKey));
    const occupied = state.occupied;

    // neighbour cell key → { cell, scope, kind }
    // Using a Map keyed by neighbour cell ensures each neighbour is
    // classified once even if multiple footprint cells touch it.
    // kind starts at "corner" and upgrades to "edge" if we later see
    // an edge contact with the same neighbour (the priority rule).
    const contacts = new Map<string, {
      cell: Cell;
      scope: "same-color" | "other-color";
      kind: ContactKind;
    }>();

    const classify = (neighbour: Cell, kind: ContactKind) => {
      const key = cellKey(neighbour);
      if (footSet.has(key)) return;       // piece touching itself, ignore
      const owner = occupied.get(key);
      if (owner === undefined) return;    // empty neighbour, irrelevant
      const scope = owner === colorIndex ? "same-color" : "other-color";
      const existing = contacts.get(key);
      if (existing === undefined) {
        contacts.set(key, { cell: neighbour, scope, kind });
      } else if (kind === "edge") {
        // upgrade: edge beats corner
        existing.kind = "edge";
      }
    };

    for (const [fc, fr] of footprint) {
      for (const [dc, dr] of EDGE_OFFSETS)   classify([fc+dc, fr+dr], "edge");
      for (const [dc, dr] of CORNER_OFFSETS) classify([fc+dc, fr+dr], "corner");
    }

    // Evaluate rules.  `forbidden` rules can fail at any point and
    // should collect ALL offenders (the user wants to see every edge
    // they're illegally touching, not just the first).  `required`
    // rules can only fail after we've confirmed no satisfying contact
    // exists, which we check in a second pass.
    //
    // We run forbidden first.  If you're both missing corner contact
    // AND have an illegal edge touch, the edge touch is the more
    // actionable feedback — slide the piece away from that edge and
    // you might discover a legal corner spot.

    for (const rule of this.rules) {
      if (rule.forbidden === undefined) continue;
      const offenders: Cell[] = [];
      for (const contact of contacts.values()) {
        if (contact.scope === rule.scope && contact.kind === rule.forbidden) {
          offenders.push(contact.cell);
        }
      }
      if (offenders.length > 0) {
        return { ok: false, reason: "forbidden-contact", conflicts: offenders };
      }
    }

    // Required-contact rules.  Skip on first move — there's nothing
    // on the board to satisfy them with yet.
    if (!isFirstMove) {
      for (const rule of this.rules) {
        if (rule.required === undefined) continue;
        let satisfied = false;
        for (const contact of contacts.values()) {
          if (contact.scope === rule.scope && contact.kind === rule.required) {
            satisfied = true;
            break;
          }
        }
        if (!satisfied) {
          // Nothing to highlight — the problem is ABSENCE of contact.
          return { ok: false, reason: "no-required-contact", conflicts: [] };
        }
      }
    }

    return { ok: true };
  }

  // -------------------------------------------------------------------------
  //  Search — every legal placement for a colour
  // -------------------------------------------------------------------------

  /**
   * Every legal placement available to `color`.
   *
   * Naively this is (pieces in hand) × (orientations) × (every board
   * cell), but we prune by anchor candidates: a legal placement must
   * either cover the starting anchor (first move) or have at least
   * one cell corner-adjacent to an existing same-colour cell.  So the
   * set of interesting anchor POSITIONS is bounded by the frontier of
   * the colour's existing blob, which is small.
   *
   * For each frontier corner, for each piece, for each orientation,
   * for each CELL in that orientation (because any cell of the piece
   * could be the one that hits the frontier corner), we derive the
   * anchor offset that would land that cell on that corner, build
   * the footprint, and run isLegal().  Duplicates are deduped by
   * placement key (pieceId + orientation + anchor) — the same
   * placement can be reached via multiple frontier cells.
   *
   * Worst case ~ 21 × 5 (avg orient) × 5 (avg cells) × frontier.
   * Frontier on a 20×20 board in the endgame might be a couple
   * hundred cells; total under 100k isLegal() calls, each of which
   * is a dozen Map lookups.  Plenty fast for hover-time use;
   * memoize on the store side if it ever shows up in a profile.
   */
  legalPlacementsFor(
    state: GameState,
    color: ColorIndex,
    shapes: ReadonlyMap<string, CompiledShape>,
    isFirstMove: boolean,
  ): CandidatePlacement[] {
    const hand = state.hands.get(color);
    if (hand === undefined || hand.size === 0) return [];

    const targets = this.frontierCells(state, color, isFirstMove);
    if (targets.length === 0) return [];

    const seen = new Set<string>();
    const results: CandidatePlacement[] = [];

    for (const pieceId of hand) {
      const shape = shapes.get(pieceId);
      if (shape === undefined) continue;

      for (let oi = 0; oi < shape.orientations.length; oi++) {
        const orient = shape.orientations[oi]!;

        for (const target of targets) {
          // Try landing each cell of this orientation on `target`.
          // The anchor that achieves that is target - orient[k].
          for (const [ox, oy] of orient) {
            const anchor: Cell = [target[0] - ox, target[1] - oy];
            const dedupeKey = `${pieceId}|${oi}|${anchor[0]},${anchor[1]}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);

            const footprint = translate(orient, anchor);
            const placement: CandidatePlacement = {
              colorIndex: color,
              pieceId,
              orientation: oi,
              anchor,
              footprint,
            };
            if (this.isLegal(state, placement, isFirstMove).ok) {
              results.push(placement);
            }
          }
        }
      }
    }

    return results;
  }

  /**
   * Short-circuit version — returns as soon as any legal placement is
   * found.  Drives auto-pass.
   *
   * Same search as legalPlacementsFor but without the results array.
   * Duplicated loop structure rather than factored into a generator
   * because the early-return makes the control flow genuinely
   * different — a generator would need a "found" flag threaded
   * through which is just as much code and slower.
   */
  hasAnyLegalMove(
    state: GameState,
    color: ColorIndex,
    shapes: ReadonlyMap<string, CompiledShape>,
    isFirstMove: boolean,
  ): boolean {
    const hand = state.hands.get(color);
    if (hand === undefined || hand.size === 0) return false;

    const targets = this.frontierCells(state, color, isFirstMove);
    if (targets.length === 0) return false;

    const seen = new Set<string>();

    for (const pieceId of hand) {
      const shape = shapes.get(pieceId);
      if (shape === undefined) continue;
      for (let oi = 0; oi < shape.orientations.length; oi++) {
        const orient = shape.orientations[oi]!;
        for (const target of targets) {
          for (const [ox, oy] of orient) {
            const anchor: Cell = [target[0] - ox, target[1] - oy];
            const dk = `${pieceId}|${oi}|${anchor[0]},${anchor[1]}`;
            if (seen.has(dk)) continue;
            seen.add(dk);
            const footprint = translate(orient, anchor);
            const p: CandidatePlacement = {
              colorIndex: color, pieceId, orientation: oi, anchor, footprint,
            };
            if (this.isLegal(state, p, isFirstMove).ok) return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Cells where the next piece COULD go.  For first move this is just
   * the anchor cell.  For subsequent moves it's every empty cell that
   * is corner-adjacent to an existing same-colour cell — those are
   * the only cells a legal placement could possibly cover, since
   * standard Blokus requires corner contact.
   *
   * This is a HEURISTIC seed for the search, not a legality check.
   * It's tuned for the standard rule (`required: "corner"` on
   * same-colour).  If a variant drops that required-rule, this seed
   * would miss legal placements — handle by falling back to the full
   * board scan when no same-colour required-contact rule exists.
   */
  private frontierCells(
    state: GameState,
    color: ColorIndex,
    isFirstMove: boolean,
  ): Cell[] {
    if (isFirstMove) {
      const anchor = this.anchors.get(color);
      return anchor ? [anchor] : [];
    }

    // Does the ruleset actually require same-colour contact?  If not,
    // the frontier heuristic is wrong and we must scan the whole board.
    // (Forbidden-only rulesets, or required-other-colour variants.)
    const hasSameRequirement = this.rules.some(
      (r) => r.scope === "same-color" && r.required !== undefined,
    );
    if (!hasSameRequirement) {
      return this.allEmptyCells(state);
    }

    const { width, height } = this.board;
    const seen = new Set<string>();
    const out: Cell[] = [];

    for (const [key, owner] of state.occupied) {
      if (owner !== color) continue;
      const [cs, rs] = key.split(",");
      const c = Number(cs), r = Number(rs);
      // Corner neighbours only — edge-adjacent cells can't be the
      // "satisfying contact" cell under the corner-touch rule.  But
      // a piece could still extend THROUGH an edge-adjacent empty
      // cell to reach a corner, so in principle we'd want those too.
      // Covered automatically by the outer loop in
      // legalPlacementsFor: every cell of the piece is tried on each
      // frontier cell, so extensions through edge-adjacent empties
      // get found when a different cell of the piece hits the corner.
      for (const [dc, dr] of CORNER_OFFSETS) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nc >= width || nr < 0 || nr >= height) continue;
        const nkey = `${nc},${nr}`;
        if (state.occupied.has(nkey)) continue;
        if (seen.has(nkey)) continue;
        seen.add(nkey);
        out.push([nc, nr]);
      }
    }
    return out;
  }

  private allEmptyCells(state: GameState): Cell[] {
    const { width, height } = this.board;
    const out: Cell[] = [];
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        if (!state.occupied.has(`${c},${r}`)) out.push([c, r]);
      }
    }
    return out;
  }
}
