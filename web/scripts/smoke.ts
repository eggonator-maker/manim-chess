/**
 * Engine smoke test.  No browser, no React, no three.
 *
 * Exercises the exact chain that runs at store-init time:
 *   PRESETS → loadGameRecord → buildTopology → stateFromPosition
 *   → RuleSet → legalMoves → applyMove → undoMove → gameOver
 *
 * Any throw here = the app white-screens on load.
 * Exit code 0 = the engine layer is sound.
 */

import {
  loadGameRecord,
  exportGameRecord,
  stateToPosition,
} from "../src/engine/serialization";
import { applyMove, undoMove, standardStartPosition } from "../src/engine/state";
import { RuleSet } from "../src/engine/rules";
import { CylinderTopology, FlatTopology, TorusTopology } from "../src/engine/topology";
import { Color } from "../src/engine/types";
import { parseSquare } from "../src/engine/notation";
import { PRESETS, TORUS, CYLINDER } from "../src/presets";

let failed = 0;
const ok = (cond: unknown, msg: string) => {
  if (cond) console.log(`  ok   ${msg}`);
  else { console.log(`  FAIL ${msg}`); failed++; }
};

// ---------------------------------------------------------------------------
// Part 1: per-preset engine round-trip at the default size (8)
// ---------------------------------------------------------------------------

for (const [key, entry] of Object.entries(PRESETS)) {
  console.log(`\n[${key} @ 8×8]`);
  const record = entry.build(8, 8);
  const g = loadGameRecord(record);

  ok(g.topology.nf === 8 && g.topology.nr === 8,
    `topology built (${g.topology.id}, ${g.topology.nf}×${g.topology.nr})`);
  ok(g.currentState.pieces.size === record.start.placements.length,
    `position hydrated (${g.currentState.pieces.size} pieces)`);
  ok(g.currentState.turn === Color.WHITE, `white to move`);

  // Enumerate every legal move from the start position.  This hits
  // every generator (slide, hop, pawn) and the check filter.
  const all = g.ruleset.legalMoves(g.currentState);
  ok(all.length > 0, `${all.length} legal moves from start`);

  // Play the first move, check turn flipped, then undo round-trips.
  const m = all[0]!;
  const { next, played } = applyMove(
    g.currentState, m.origin, m.destination, m.promotion,
  );
  ok(next.turn === Color.BLACK, `turn flipped after move`);
  ok(next.pieces.size === g.currentState.pieces.size - (m.capture ? 1 : 0),
    `piece count correct after ${m.capture ? "capture" : "quiet move"}`);

  const back = undoMove(next, played);
  ok(back.pieces.size === g.currentState.pieces.size,
    `undo restores piece count`);
  ok(back.turn === Color.WHITE, `undo restores turn`);

  // Terminal detection shouldn't think the start position is over.
  ok(g.ruleset.gameOver(g.currentState) === null,
    `start position not game-over`);

  // Export round-trip.
  const out = exportGameRecord(g.record, [played], "in-progress");
  ok(out.moves.length === 1 && out.moves[0] === played.uci,
    `export writes move log (${played.uci})`);

  // Torus-specific sanity: wraparound actually works on both axes.
  if (g.topology.id === "torus") {
    const wrapped = g.topology.step([0, 0], -1, -1);
    ok(wrapped !== null && wrapped[0] === g.topology.nf - 1
       && wrapped[1] === g.topology.nr - 1,
      `torus wrap: step([0,0], -1,-1) → [${wrapped}]`);
  }
}

// ---------------------------------------------------------------------------
// Part 2: board size is actually a knob
// ---------------------------------------------------------------------------

console.log(`\n[variable square n]`);

for (const n of [4, 6, 8, 12, 16]) {
  for (const [key, entry] of Object.entries(PRESETS)) {
    const record = entry.build(n, n);
    const g = loadGameRecord(record);
    // 4 pieces per file × n files, always.  This catches both "army
    // generator didn't scale" and "pieces landed on the same square
    // and collided in the Map".
    ok(g.currentState.pieces.size === 4 * n,
      `${key} ${n}×${n}: ${g.currentState.pieces.size} pieces (expect ${4 * n})`);
    // Engine must at least enumerate moves without throwing.  The
    // actual count is topology-dependent and not worth asserting on.
    const moves = g.ruleset.legalMoves(g.currentState);
    ok(moves.length > 0, `${key} ${n}×${n}: ${moves.length} legal moves`);
  }
}

// Torus start-position branch gates on nr (ranks), not nf (files) —
// the fit check is vertical.  A 12×4 torus (wide, short) falls back
// to standard; a 4×12 torus (narrow, tall) uses the offset.
{
  const offset = TORUS(8, 8).start.placements
    .filter(p => p.color === "white" && p.pieceTypeId !== "P")
    .map(p => p.square[1]);
  ok(offset.every(r => r === 1),
    `torus 8×8 uses offset start (white back rank on row 1)`);

  const cramped = TORUS(4, 4).start.placements
    .filter(p => p.color === "white" && p.pieceTypeId !== "P")
    .map(p => p.square[1]);
  ok(cramped.every(r => r === 0),
    `torus 4×4 falls back to standard start (white back rank on row 0)`);

  // The axis-specificity regression test.  If someone later "fixes"
  // the fit check to gate on nf (or min, or max), one of these flips.
  const wideShort = TORUS(12, 4).start.placements
    .filter(p => p.color === "white" && p.pieceTypeId !== "P")
    .map(p => p.square[1]);
  ok(wideShort.every(r => r === 0),
    `torus 12×4 falls back (nr=4 too short, nf=12 irrelevant)`);

  const narrowTall = TORUS(4, 12).start.placements
    .filter(p => p.color === "white" && p.pieceTypeId !== "P")
    .map(p => p.square[1]);
  ok(narrowTall.every(r => r === 1),
    `torus 4×12 uses offset (nr=12 fits, nf=4 irrelevant)`);
}

// Slider range caps: cylinder scales with nf (the wrapping axis),
// torus with min(nf, nr) (the shorter period).
{
  ok(CYLINDER(8, 8).board.sliderRangeOverrides!.R === 4,
    `cylinder 8×8 → slider cap 4 (historical)`);
  ok(TORUS(8, 8).board.sliderRangeOverrides!.R === 3,
    `torus 8×8 → slider cap 3 (historical)`);
  ok(CYLINDER(12, 12).board.sliderRangeOverrides!.R === 6,
    `cylinder 12×12 → slider cap 6 (scales as nf/2)`);

  // Axis-specificity: a 16-wide-by-6-tall cylinder caps like 16×16,
  // NOT like 6×6.  The circumference is the file axis.
  ok(CYLINDER(16, 6).board.sliderRangeOverrides!.R === 8,
    `cylinder 16×6 → slider cap 8 (nf drives it, nr ignored)`);
  ok(CYLINDER(6, 16).board.sliderRangeOverrides!.R === 3,
    `cylinder 6×16 → slider cap 3 (nf=6 drives it)`);

  // Torus uses the short axis — conservative on rectangular boards.
  ok(TORUS(8, 16).board.sliderRangeOverrides!.R === 3,
    `torus 8×16 → slider cap 3 (min(8,16)=8 drives it)`);
  ok(TORUS(16, 8).board.sliderRangeOverrides!.R === 3,
    `torus 16×8 → slider cap 3 (symmetric, same answer)`);
}

// ---------------------------------------------------------------------------
// Part 2b: rectangular boards — the actual N×M feature
// ---------------------------------------------------------------------------

console.log(`\n[rectangular nf×nr]`);

// Piece count depends ONLY on nf (files = back-rank width).  The
// rank count just changes where the black army sits, not how big it
// is.  This pair of assertions is symmetric: if either fails, the
// army generator mixed up its axes.
for (const [nf, nr] of [[6, 10], [10, 6], [8, 12], [12, 8], [4, 16]] as const) {
  for (const [key, entry] of Object.entries(PRESETS)) {
    const record = entry.build(nf, nr);
    const g = loadGameRecord(record);
    ok(g.currentState.pieces.size === 4 * nf,
      `${key} ${nf}×${nr}: ${g.currentState.pieces.size} pieces `
      + `(4×nf = ${4 * nf})`);
    ok(g.topology.nf === nf && g.topology.nr === nr,
      `${key} ${nf}×${nr}: topology dims round-trip through schema`);
    const moves = g.ruleset.legalMoves(g.currentState);
    ok(moves.length > 0, `${key} ${nf}×${nr}: ${moves.length} legal moves`);
  }
}

// standardStartPosition: black back rank sits on nr-1, not nf-1.
{
  const pos = standardStartPosition(6, 12);
  const blackBack = pos.placements
    .filter(p => p.color === "black" && p.pieceTypeId !== "P")
    .map(p => p.square[1]);
  ok(blackBack.every(r => r === 11) && blackBack.length === 6,
    `standardStartPosition(6,12): 6 black back-rank pieces on row 11`);
}

// Rectangular wrap: each axis uses its own period.  Step off the
// top-right corner of an 8×12 torus and you should land at [7, 11],
// not [7, 7] (which you'd get with a single-period wrap).
{
  const t = new TorusTopology(8, 12);
  const wrapped = t.step([0, 0], -1, -1);
  ok(wrapped !== null && wrapped[0] === 7 && wrapped[1] === 11,
    `torus 8×12 wrap: step([0,0], -1,-1) → [7,11] (per-axis period)`);

  // Cylinder wraps files but clamps ranks.
  const c = new CylinderTopology(8, 12);
  ok(c.step([0, 5], -1, 0)?.[0] === 7,
    `cylinder 8×12: file wrap works`);
  ok(c.step([5, 11], 0, 1) === null,
    `cylinder 8×12: rank 12 is off-board (nr=12 boundary, not nf=8)`);
}

// Cylinder radius derives from nf, not nr.  An 8×16 cylinder has the
// same tube as an 8×4 cylinder — just taller.
{
  const c1 = new CylinderTopology(8, 16);
  const c2 = new CylinderTopology(8, 4);
  ok(Math.abs(c1.radius - c2.radius) < 1e-12,
    `cylinder radius ignores nr (8×16 radius ${c1.radius.toFixed(4)} `
    + `== 8×4 radius ${c2.radius.toFixed(4)})`);
  // And varying nf DOES change it.
  const c3 = new CylinderTopology(12, 8);
  ok(Math.abs(c3.radius - c1.radius) > 0.1,
    `cylinder radius varies with nf (12×8 radius ${c3.radius.toFixed(4)} `
    + `!= 8×16 radius ${c1.radius.toFixed(4)})`);
}

// Torus R clamp.  At nf=nr the natural R (= nr/2π) equals r, which
// would be a degenerate horn torus — the clamp forces R ≥ 2.2r.
// At nr >> nf the natural R wins and the hole opens up.
{
  const tSquare = new TorusTopology(8, 8);
  ok(Math.abs(tSquare.R - 2.2 * tSquare.r) < 1e-12,
    `torus 8×8: R clamped to 2.2r (R=${tSquare.R.toFixed(4)}, `
    + `r=${tSquare.r.toFixed(4)}) — same shape as pre-refactor`);

  // At 8×20, nr/(2π) ≈ 3.18 > 2.2·r ≈ 2.80 → natural R wins.
  const tTall = new TorusTopology(8, 20);
  const naturalR = 20 / (2 * Math.PI);
  ok(Math.abs(tTall.R - naturalR) < 1e-12,
    `torus 8×20: R = nr/(2π) ≈ ${naturalR.toFixed(4)} `
    + `(natural wins over clamp)`);
  ok(tTall.r === tSquare.r,
    `torus 8×20: r unchanged from 8×8 (nf drives r, nr drives R)`);
}

// Notation: per-axis bounds.  "a12" is legal on a 4×12 board (nf=4,
// nr=12 → file a is in-range, rank 12 is in-range) but illegal on a
// 12×4 board (rank 12 > nr=4).
{
  const sq = parseSquare("a12", 4, 12);
  ok(sq[0] === 0 && sq[1] === 11,
    `parseSquare("a12", 4, 12) → [0, 11]`);

  let threw = false;
  try { parseSquare("a12", 12, 4); } catch { threw = true; }
  ok(threw, `parseSquare("a12", 12, 4) throws (rank 12 > nr=4)`);

  // And the reverse: "e1" is legal on 12×4 but not on 4×12.
  threw = false;
  try { parseSquare("e1", 4, 12); } catch { threw = true; }
  ok(threw, `parseSquare("e1", 4, 12) throws (file e > nf=4)`);
}

// Backward-compat: a pre-N×M game record (bare {n: 8}, no `m`)
// loads as square.  Every file a user exported before today has this
// shape.
{
  const oldRecord = PRESETS.flat!.build(8, 8);
  // Simulate an old export by stripping `m`.
  delete (oldRecord.board as { m?: number }).m;
  const g = loadGameRecord(oldRecord);
  ok(g.topology.nf === 8 && g.topology.nr === 8,
    `pre-N×M export (bare {n:8}) loads as 8×8`);
}

// ---------------------------------------------------------------------------
// Part 3: sagitta clearance — the torus clipping fix
// ---------------------------------------------------------------------------

console.log(`\n[sagitta clearance]`);

{
  const PIECE_LIFT = 0.03;      // from theme.ts
  const PIECE_HALF = 0.7 / 2;   // PIECE_SCALE / 2

  const t8 = new TorusTopology(8);
  const s8 = t8.sagittaClearance(PIECE_HALF);
  // The whole point of the fix: at n=8 defaults, the sagitta exceeds
  // PIECE_LIFT.  If this assertion fails, either the torus radii
  // changed (fine, but update the comment in TorusTopology) or the
  // clearance formula is wrong (not fine).
  ok(s8 > PIECE_LIFT,
    `torus n=8: clearance ${s8.toFixed(4)} > lift ${PIECE_LIFT} `
    + `(proves glyphs WOULD clip without it)`);
  // Cross-check against the closed form so we notice if someone
  // "simplifies" the sqrt into an approximation.
  const rho = t8.R - t8.r;
  const expect = rho - Math.sqrt(rho * rho - PIECE_HALF * PIECE_HALF);
  ok(Math.abs(s8 - expect) < 1e-12,
    `torus n=8: clearance matches closed form ρ−√(ρ²−h²) = ${expect.toFixed(4)}`);

  // Smaller n → tighter throat → more clearance needed.  This is the
  // property that makes the fix survive the size knob we just added.
  const s6 = new TorusTopology(6).sagittaClearance(PIECE_HALF);
  const s12 = new TorusTopology(12).sagittaClearance(PIECE_HALF);
  ok(s6 > s8 && s8 > s12,
    `clearance scales inversely with n (${s6.toFixed(4)} > ${s8.toFixed(4)} > ${s12.toFixed(4)})`);

  // Degenerate-input guard: h ≥ throat radius shouldn't NaN.
  const wide = new TorusTopology(8).sagittaClearance(999);
  ok(Number.isFinite(wide) && wide > 0,
    `h ≥ ρ doesn't NaN (clamped to ${wide.toFixed(4)})`);
}

// ---------------------------------------------------------------------------
// Part 4: custom-preset save→load round-trip
//
// This is the contract the position editor depends on.  `saveCustomPreset`
// builds a GameRecord via `stateToPosition(gameState)` and shoves it into
// localStorage; `loadCustomPreset` reads it back out and feeds it through
// `loadGameRecord`.  We can't exercise localStorage here (node, no DOM),
// but the localStorage layer is 30 lines of JSON.stringify/parse — the
// risk is in stateToPosition and loadGameRecord disagreeing on a field.
// If they do, a saved preset loads with subtly wrong pieces and the user
// won't know until they try to play it.
//
// We play a couple of moves before snapshotting so `hasMoved` is true on
// some pieces and the turn isn't the default — verifies those fields
// actually survive the trip rather than coincidentally matching their
// zero-values.
// ---------------------------------------------------------------------------

console.log(`\n[custom preset round-trip]`);
{
  const base = PRESETS.cylinder!.build(8, 10);
  const g0 = loadGameRecord(base);

  // Two plies — white moves, black moves.  Gets us a non-white turn
  // and at least two pieces with hasMoved=true.
  let s = g0.currentState;
  const m1 = g0.ruleset.legalMoves(s)[0]!;
  s = applyMove(s, m1.origin, m1.destination, m1.promotion).next;
  const m2 = g0.ruleset.legalMoves(s)[0]!;
  s = applyMove(s, m2.origin, m2.destination, m2.promotion).next;

  // This is exactly what saveCustomPreset does: spread the record,
  // overwrite start with a live-state snapshot, clear the move list.
  const snapshot = {
    ...base,
    meta: { title: "smoke-preset" },
    start: stateToPosition(s),
    moves: [] as string[],
    result: "in-progress" as const,
  };

  // Simulate the JSON.stringify → localStorage → JSON.parse that
  // customPresets.ts does.  Guards against anything in the snapshot
  // being structurally-cloneable-but-not-JSON-serialisable (Maps,
  // BigInt, undefined properties that should have been null).
  const reparsed = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;

  const g1 = loadGameRecord(reparsed);

  ok(g1.topology.id === "cylinder"
    && g1.topology.nf === 8
    && g1.topology.nr === 10,
    `board def survives: ${g1.topology.id} ${g1.topology.nf}×${g1.topology.nr}`);

  ok(g1.currentState.turn === s.turn,
    `turn survives (was ${s.turn === Color.WHITE ? "white" : "black"})`);

  ok(g1.currentState.pieces.size === s.pieces.size,
    `piece count survives (${s.pieces.size})`);

  // Field-for-field compare.  Map iteration order differs between the
  // two sides (original is insertion order, reloaded is placement-
  // array order) — so we walk one and look up in the other by key.
  let badFields = 0;
  for (const [k, a] of s.pieces) {
    const b = g1.currentState.pieces.get(k);
    if (!b) { badFields++; continue; }
    if (a.typeId !== b.typeId) badFields++;
    if (a.color !== b.color) badFields++;
    if (a.hasMoved !== b.hasMoved) badFields++;
    if (a.facing[0] !== b.facing[0] || a.facing[1] !== b.facing[1]) badFields++;
  }
  ok(badFields === 0,
    `all ${s.pieces.size} pieces survive field-for-field (typeId/color/hasMoved/facing)`);

  // The moved pieces should still have hasMoved=true after the round
  // trip.  Distinguishes "field survived" from "field defaulted to a
  // value that happened to match".
  let movedCount = 0;
  for (const p of g1.currentState.pieces.values()) {
    if (p.hasMoved) movedCount++;
  }
  ok(movedCount >= 2,
    `hasMoved survives (${movedCount} moved pieces came back moved, not reset)`);

  // And the ruleset still functions on the reloaded position — same
  // path loadCustomPreset takes when you hit the Load button.
  const movesAfter = g1.ruleset.legalMoves(g1.currentState);
  ok(movesAfter.length > 0,
    `reloaded position is playable (${movesAfter.length} legal moves)`);
}

// ---------------------------------------------------------------------------
// Part 5: insufficient material — dead-position detection
//
// FIDE art. 5.2.2.  Tested against the conservative set: K vs K,
// K+N vs K, K+B… vs K+B… all same colour.  The NON-dead cases matter
// more than the dead ones — a false positive means the game ends
// early with a forceable win still on the board.
//
// The bishop-colour case has a topology hook: on an odd-period
// periodic axis, a bishop can change (f+r) parity by wrapping once,
// so same-colour bishops aren't locked to one colour and the position
// isn't dead.  One pair of assertions per topology class pins that.
// ---------------------------------------------------------------------------

console.log(`\n[insufficient material]`);
{
  // Build a GameState from scratch — don't need a full GameRecord
  // for a pure rules-layer check.  The RuleSet needs a piece catalog
  // but only reads isRoyal from it; the built-in K-fallback fires
  // with an empty catalog so we can pass [].
  type PieceSpec = [string, Color, [number, number]];
  const mkState = (topo: FlatTopology | CylinderTopology | TorusTopology,
                   specs: PieceSpec[]) => ({
    topology: topo,
    turn: Color.WHITE,
    pieces: new Map(specs.map(([typeId, color, sq]) => [
      `${sq[0]},${sq[1]}`,
      { typeId, color, facing: [0, color === Color.WHITE ? 1 : -1] as const,
        hasMoved: false },
    ])),
  });
  const rules = new RuleSet([]);
  const flat8 = new FlatTopology(8, 8);

  // --- the dead cases ------------------------------------------------
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
    ])) === "insufficient-material",
    `K vs K → insufficient material`);

  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["N", Color.WHITE, [1, 0]],
    ])) === "insufficient-material",
    `K+N vs K → insufficient material`);

  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["B", Color.WHITE, [2, 0]],  // (2+0)&1 = 0, light
    ])) === "insufficient-material",
    `K+B vs K → insufficient material`);

  // K+B vs K+B, same colour.  c1 and a3 both have (f+r) even.
  // THE case the user hit: bishops that can never attack each other
  // and can never cover the other colour.
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["B", Color.WHITE, [2, 0]],  // light
      ["B", Color.BLACK, [0, 2]],  // light
    ])) === "insufficient-material",
    `K+B vs K+B same-colour bishops → insufficient material`);

  // Three bishops, all same colour — still dead.  Tests the
  // `.every()` path, not just the two-bishop special case.
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["B", Color.WHITE, [2, 0]], ["B", Color.WHITE, [0, 2]],
      ["B", Color.BLACK, [6, 0]],
    ])) === "insufficient-material",
    `K+2B vs K+B, all three same colour → insufficient material`);

  // --- the NOT-dead cases (the ones that matter) ---------------------
  // K+B vs K+B on OPPOSITE colours — helpmate exists.  If this
  // returns dead, the check is using `length === 2` instead of
  // actually comparing parities.
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["B", Color.WHITE, [2, 0]],  // (2+0)&1 = 0
      ["B", Color.BLACK, [5, 7]],  // (5+7)&1 = 0... wait, both light
    ])) === "insufficient-material",
    `(sanity: c1 and f8 are both light squares)`);
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["B", Color.WHITE, [2, 0]],  // (2+0)&1 = 0, light
      ["B", Color.BLACK, [2, 7]],  // (2+7)&1 = 1, dark
    ])) === null,
    `K+B vs K+B OPPOSITE-colour bishops → NOT dead (helpmate exists)`);

  // K+N vs K+N — NOT dead.  Knights can cooperate in a helpmate.
  // Pins the knight check at `=== 1` not `>= 1`.
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["N", Color.WHITE, [1, 0]], ["N", Color.BLACK, [1, 7]],
    ])) === null,
    `K+N vs K+N → NOT dead (helpmate exists)`);

  // K+N+N vs K — NOT dead.  Forceable under FIDE (barely, within
  // 50 moves only in some corners).  Pins `=== 1` from the other side.
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["N", Color.WHITE, [1, 0]], ["N", Color.WHITE, [6, 0]],
    ])) === null,
    `K+2N vs K → NOT dead`);

  // K+B+N vs K — NOT dead (easy forced win, actually).  Pins the
  // knight-count and bishop-count gates being independent.
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["B", Color.WHITE, [2, 0]], ["N", Color.WHITE, [1, 0]],
    ])) === null,
    `K+B+N vs K → NOT dead (forced win)`);

  // Any pawn → NOT dead (might promote).
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["P", Color.WHITE, [0, 1]],
    ])) === null,
    `K+P vs K → NOT dead (pawn might promote)`);

  // Any rook → NOT dead.
  ok(rules.gameOver(mkState(flat8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["R", Color.WHITE, [0, 0]],
    ])) === null,
    `K+R vs K → NOT dead`);

  // --- topology hook --------------------------------------------------
  // Odd-circumference cylinder: the file axis wraps with period 7,
  // which is odd, so a bishop stepping (-1,+1) off file 0 lands on
  // file 6 — net file displacement of +6, flipping (f+r) parity.
  // Same-colour bishops are NOT colour-locked here → NOT dead.
  const cyl7 = new CylinderTopology(7, 8);
  ok(rules.gameOver(mkState(cyl7, [
      ["K", Color.WHITE, [3, 0]], ["K", Color.BLACK, [3, 7]],
      ["B", Color.WHITE, [2, 0]], ["B", Color.BLACK, [0, 2]], // both f+r even
    ])) === null,
    `K+B vs K+B same-colour on 7×8 CYLINDER → NOT dead `
    + `(odd nf, bishop can wrap-flip colour)`);

  // Even-circumference cylinder: colour IS locked.
  const cyl8 = new CylinderTopology(8, 8);
  ok(rules.gameOver(mkState(cyl8, [
      ["K", Color.WHITE, [4, 0]], ["K", Color.BLACK, [4, 7]],
      ["B", Color.WHITE, [2, 0]], ["B", Color.BLACK, [0, 2]],
    ])) === "insufficient-material",
    `K+B vs K+B same-colour on 8×8 cylinder → dead `
    + `(even nf, colour locked)`);

  // Odd-×-odd torus: BOTH axes break colour-locking.
  const tor7 = new TorusTopology(7, 7);
  ok(rules.gameOver(mkState(tor7, [
      ["K", Color.WHITE, [3, 0]], ["K", Color.BLACK, [3, 4]],
      ["B", Color.WHITE, [2, 0]],
    ])) === null,
    `K+B vs K on 7×7 TORUS → NOT dead (odd period, bishop reaches both colours)`);

  // But K vs K is still dead everywhere — no material is no material
  // regardless of topology.
  ok(rules.gameOver(mkState(tor7, [
      ["K", Color.WHITE, [3, 0]], ["K", Color.BLACK, [3, 4]],
    ])) === "insufficient-material",
    `K vs K on 7×7 torus → still dead (topology irrelevant for zero material)`);
}

// ---------------------------------------------------------------------------
// Part 6: auto-log at game-over — through the ACTUAL store
//
// Everything above exercises engine/ in isolation.  This section pulls
// in store/gameStore to verify the ledger hook in `_commitMove` fires
// with the right winner on the right frame.  Zustand's `create()`
// works fine in Node — the hook itself needs React, but `.getState()`/
// `.setState()` don't.  readPlayers()/readGameLog() hit `localStorage`
// at module-eval but are try/catch-wrapped; under Node they throw
// ReferenceError, swallow it, and return empty.
//
// Runs LAST because the store is a singleton.  Whatever state this
// section leaves it in would pollute any assertions after it.
// ---------------------------------------------------------------------------

console.log(`\n[auto-log at mate]`);
{
  const { useGameStore } = await import("../src/store/gameStore");
  const S = useGameStore;

  // Mate in 1: BK a8, WK a6, WQ b1 → Qb7#.
  //   After Qb7: BK's squares are a7 (Q attacks), b8 (Q attacks),
  //   b7 (Q sits there, WK covers).  BK in check from Q.  Mate.
  S.getState().setPlayer("white", "alice");
  S.getState().setPlayer("black", "bob");
  S.getState().newGame("flat", 8, 8);
  S.getState().setEditorMode(true);
  S.getState().clearBoard();
  S.getState().setEditorBrush({ typeId: "K", color: Color.BLACK });
  S.getState().paintSquare([0, 7]); // BK a8
  S.getState().setEditorBrush({ typeId: "K", color: Color.WHITE });
  S.getState().paintSquare([0, 5]); // WK a6
  S.getState().setEditorBrush({ typeId: "Q", color: Color.WHITE });
  S.getState().paintSquare([1, 0]); // WQ b1
  S.getState().setTurn(Color.WHITE);
  S.getState().setEditorMode(false);

  const before = S.getState().gameLog.length;

  // Play Qb7# through the selection FSM — same path a real click takes.
  await S.getState().clickSquare([1, 0]); // select queen
  await S.getState().clickSquare([1, 6]); // b7, deliver mate

  ok(S.getState().gameOver === "checkmate",
    `Qb7 is actually mate (gameOver = ${S.getState().gameOver})`);

  ok(S.getState().gameLog.length === before + 1,
    `game-over appends exactly one ledger entry`);

  const logged = S.getState().gameLog[0]!;
  // The crux: applyMove flipped turn to BLACK (state.ts:183), black
  // has no moves and is in check → checkmate → black loses → WHITE
  // wins.  If someone "fixes" the winner derivation to read
  // `next.turn` directly instead of its complement, this flips.
  ok(logged.winner === "white",
    `winner is the side that moved, NOT next.turn `
    + `(winner=${logged.winner}, loser had the turn)`);
  ok(logged.white === "alice" && logged.black === "bob",
    `seat names are snapshotted into the entry`);
  ok(logged.result === "checkmate" && logged.plies === 1,
    `result=checkmate, plies=1`);

  // Undo the mating move.  The ledger must NOT shrink — a logged
  // result is a historical fact, not a projection of board state.
  S.getState().undo();
  ok(S.getState().gameOver === null,
    `undo clears gameOver (board is live again)`);
  ok(S.getState().gameLog.length === before + 1,
    `undo does NOT un-log the result (still ${before + 1} entries)`);
}

console.log(failed === 0 ? `\n✓ all good` : `\n✗ ${failed} failure(s)`);
process.exit(failed === 0 ? 0 : 1);
