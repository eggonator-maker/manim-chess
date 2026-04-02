/**
 * Throwaway engine smoke test.  Not a test suite — just the six
 * checks from the plan's verification section, run with tsx.  Fails
 * loud on the first assertion that doesn't hold.
 *
 * Delete or .gitignore once a real test runner lands.
 */

import { RuleSet } from "./src/engine/rules";
import { uniqueOrientations } from "./src/engine/shapes";
import {
  advanceTurn,
  applyPlacement,
  currentPlayer,
  type GameState,
} from "./src/engine/state";
import { score } from "./src/engine/scoring";
import { compileShapes, loadGameRecord } from "./src/engine/serialization";
import { translate } from "./src/engine/types";
import { CLASSIC, ROTATING_2P, STANDARD_PIECES } from "./src/presets";

let failed = 0;
function check(name: string, cond: boolean, actual?: unknown) {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    console.error(`  ✗ ${name}${actual !== undefined ? ` — got ${JSON.stringify(actual)}` : ""}`);
    failed++;
  }
}

// ---------------------------------------------------------------------------
// 1. Load CLASSIC, assert 4 hands × 21 pieces each
// ---------------------------------------------------------------------------
console.log("\n[1] CLASSIC loads with full hands");
{
  const loaded = loadGameRecord(CLASSIC());
  check("4 colours", loaded.gameState.hands.size === 4, loaded.gameState.hands.size);
  for (const [color, hand] of loaded.gameState.hands) {
    check(`colour ${color} has 21 pieces`, hand.size === 21, hand.size);
  }
  check("nobody has played", [...loaded.gameState.playCounts.values()].every((n) => n === 0));
}

// ---------------------------------------------------------------------------
// 2. Orientation counts — X-pentomino has 1, F-pentomino has 8
// ---------------------------------------------------------------------------
console.log("\n[2] Orientation enumeration");
{
  const shapes = compileShapes(STANDARD_PIECES);
  const x5 = shapes.get("X5")!;
  const f5 = shapes.get("F5")!;
  const i1 = shapes.get("I1")!;
  const i3 = shapes.get("I3")!;
  check("X-pentomino has 1 orientation", x5.orientations.length === 1, x5.orientations.length);
  check("F-pentomino has 8 orientations", f5.orientations.length === 8, f5.orientations.length);
  check("monomino has 1 orientation", i1.orientations.length === 1, i1.orientations.length);
  check("I-tromino has 2 orientations", i3.orientations.length === 2, i3.orientations.length);
  // flipIndex sanity: X is symmetric → flip maps to itself.
  check("X-pentomino flip is self", x5.flipIndex[0] === 0, x5.flipIndex[0]);
  // F is chiral → flip maps to a DIFFERENT orientation.
  check("F-pentomino flip differs", f5.flipIndex[0] !== 0, f5.flipIndex[0]);
  // And flipping twice gets back.
  check("F-pentomino flip is involutive", f5.flipIndex[f5.flipIndex[0]!] === 0);

  // Raw uniqueOrientations on the X-pentomino's plus-sign cell list.
  const xCells = STANDARD_PIECES.find((p) => p.id === "X5")!.cells;
  const xOrients = uniqueOrientations(xCells);
  check("raw uniqueOrientations(X) → 1", xOrients.orientations.length === 1, xOrients.orientations.length);
}

// ---------------------------------------------------------------------------
// 3. First-move legality — covering (0,0) legal, floating at (5,5) illegal
// ---------------------------------------------------------------------------
console.log("\n[3] First-move anchor rule");
{
  const loaded = loadGameRecord(CLASSIC());
  const shapes = loaded.shapes;
  const mono = shapes.get("I1")!;

  // Place monomino at (0,0) — covers Blue's corner → legal.
  const p1 = {
    colorIndex: 0,
    pieceId: "I1",
    orientation: 0,
    anchor: [0, 0] as const,
    footprint: translate(mono.orientations[0]!, [0, 0]),
  };
  const r1 = loaded.ruleset.isLegal(loaded.gameState, p1, true);
  check("monomino @ (0,0) is legal", r1.ok === true, r1);

  // Place monomino at (5,5) — doesn't cover the anchor → illegal.
  const p2 = {
    colorIndex: 0,
    pieceId: "I1",
    orientation: 0,
    anchor: [5, 5] as const,
    footprint: translate(mono.orientations[0]!, [5, 5]),
  };
  const r2 = loaded.ruleset.isLegal(loaded.gameState, p2, true);
  check("monomino @ (5,5) is illegal", r2.ok === false);
  if (r2.ok === false) {
    check("reason is missing-anchor", r2.reason === "missing-anchor", r2.reason);
    check("conflict points at (0,0)", r2.conflicts.length === 1 && r2.conflicts[0]![0] === 0 && r2.conflicts[0]![1] === 0, r2.conflicts);
  }
}

// ---------------------------------------------------------------------------
// 4. Second-move legality — corner contact legal, edge contact illegal
//    with conflict pointing at the BOARD cell (not the ghost footprint)
// ---------------------------------------------------------------------------
console.log("\n[4] Second-move adjacency rules");
{
  const loaded = loadGameRecord(CLASSIC());
  const shapes = loaded.shapes;
  const mono = shapes.get("I1")!;
  const domino = shapes.get("I2")!;

  // Step 1: place Blue's monomino at (0,0).
  const p0 = {
    colorIndex: 0, pieceId: "I1", orientation: 0,
    anchor: [0, 0] as const,
    footprint: translate(mono.orientations[0]!, [0, 0]),
  };
  const { next: afterMono } = applyPlacement(loaded.gameState, p0, "0:I1@0,0:0");

  // Step 2a: domino at (1,1)–(2,1) — corner-touches (0,0), no edge
  // touch → legal.  Domino orientation 0 is [[0,0],[1,0]] (horizontal).
  const p2a = {
    colorIndex: 0, pieceId: "I2", orientation: 0,
    anchor: [1, 1] as const,
    footprint: translate(domino.orientations[0]!, [1, 1]),
  };
  const r2a = loaded.ruleset.isLegal(afterMono, p2a, false);
  check("domino corner-adjacent is legal", r2a.ok === true, r2a);

  // Step 2b: domino at (1,0)–(2,0) — edge-touches (0,0) → illegal.
  const p2b = {
    colorIndex: 0, pieceId: "I2", orientation: 0,
    anchor: [1, 0] as const,
    footprint: translate(domino.orientations[0]!, [1, 0]),
  };
  const r2b = loaded.ruleset.isLegal(afterMono, p2b, false);
  check("domino edge-adjacent is illegal", r2b.ok === false);
  if (r2b.ok === false) {
    check("reason is forbidden-contact", r2b.reason === "forbidden-contact", r2b.reason);
    // The conflict should name the MONOMINO's cell (0,0) — the thing
    // on the board causing the rejection — not the domino's footprint.
    const hasMono = r2b.conflicts.some(([x, y]) => x === 0 && y === 0);
    check("conflict names the monomino's cell (0,0)", hasMono, r2b.conflicts);
    const hasFootprint = r2b.conflicts.some(([x, y]) => (x === 1 && y === 0) || (x === 2 && y === 0));
    check("conflict does NOT include ghost footprint", !hasFootprint, r2b.conflicts);
  }
}

// ---------------------------------------------------------------------------
// 5. Seat rotation — with colorRotation[2]=[0,1], currentPlayer flips
//    on parity of that colour's play count
// ---------------------------------------------------------------------------
console.log("\n[5] Seat rotation (ROTATING_2P)");
{
  const record = ROTATING_2P();
  const loaded = loadGameRecord(record);
  const seating = record.seating;
  const shapes = loaded.shapes;
  const ruleset = new RuleSet(record.rules, record.board);

  // colorRotation should be [[0],[1],[0,1],[1,0]].
  check("Blue rotation [0]", JSON.stringify(seating.colorRotation[0]) === "[0]");
  check("Red rotation [0,1]", JSON.stringify(seating.colorRotation[2]) === "[0,1]");
  check("Green rotation [1,0]", JSON.stringify(seating.colorRotation[3]) === "[1,0]");

  // Walk through one full cycle and a bit, placing monominos on each
  // colour's anchor then corner-adjacent cells.  What we care about
  // is who currentPlayer() resolves to at each Red turn.
  //
  // Turn sequence (B→Y→R→G wrapping):
  //   t0 B playCounts[B]=0 → P1    t4 B playCounts[B]=1 → P1
  //   t1 Y playCounts[Y]=0 → P2    t5 Y playCounts[Y]=1 → P2
  //   t2 R playCounts[R]=0 → P1    t6 R playCounts[R]=1 → P2  ← flips!
  //   t3 G playCounts[G]=0 → P2    t7 G playCounts[G]=1 → P1  ← flips!
  //
  // We only need to check the R and G turns — B and Y are fixed.
  // Rather than actually play legal moves (picking corner-adjacent
  // spots is fiddly), we directly probe currentPlayer with synthetic
  // state where playCounts is set.  This tests the resolution
  // function, which is the interesting bit.
  const fakeState = (counts: Record<number, number>, turnPtr: number): GameState => ({
    occupied: new Map(),
    hands: new Map(),
    turnPointer: turnPtr,
    passed: new Set(),
    playCounts: new Map(Object.entries(counts).map(([k, v]) => [Number(k), v])),
    lastPlaced: new Map(),
  });

  // Red's turn (turnOrder[2] = 2), first occurrence → P1 (index 0).
  check("Red 1st turn → Player 1", currentPlayer(fakeState({ 2: 0 }, 2), seating) === 0);
  // Red's turn, second occurrence → P2 (index 1).
  check("Red 2nd turn → Player 2", currentPlayer(fakeState({ 2: 1 }, 2), seating) === 1);
  // Red's turn, third occurrence → P1 again (cycles).
  check("Red 3rd turn → Player 1", currentPlayer(fakeState({ 2: 2 }, 2), seating) === 0);
  // Green's turn, first occurrence → P2.
  check("Green 1st turn → Player 2", currentPlayer(fakeState({ 3: 0 }, 3), seating) === 1);
  // Green's turn, second occurrence → P1.
  check("Green 2nd turn → Player 1", currentPlayer(fakeState({ 3: 1 }, 3), seating) === 0);

  // And for good measure, actually play through to the first Red turn
  // and check it end-to-end.
  let gs = loaded.gameState;
  const mono = shapes.get("I1")!;
  // Blue @ (0,0)
  const pb = { colorIndex: 0, pieceId: "I1", orientation: 0, anchor: [0, 0] as const,
    footprint: translate(mono.orientations[0]!, [0, 0]) };
  check("Blue first move legal", ruleset.isLegal(gs, pb, true).ok);
  gs = applyPlacement(gs, pb, "x").next;
  gs = advanceTurn(gs, seating);
  // Yellow @ (19,0)
  const py = { colorIndex: 1, pieceId: "I1", orientation: 0, anchor: [19, 0] as const,
    footprint: translate(mono.orientations[0]!, [19, 0]) };
  check("Yellow first move legal", ruleset.isLegal(gs, py, true).ok);
  gs = applyPlacement(gs, py, "x").next;
  gs = advanceTurn(gs, seating);
  // Now it's Red's turn, playCounts[Red]=0 → Player 1.
  check("After B+Y, Red's turn resolves to Player 1", currentPlayer(gs, seating) === 0, currentPlayer(gs, seating));
}

// ---------------------------------------------------------------------------
// 6. Fresh-game score — each colour at −89
// ---------------------------------------------------------------------------
console.log("\n[6] Scoring");
{
  const loaded = loadGameRecord(CLASSIC());
  const scores = score(loaded.gameState, loaded.shapes, loaded.record.scoring);
  // 1 + 2 + 3+3 + 4·5 + 5·12 = 1 + 2 + 6 + 20 + 60 = 89
  for (const [color, s] of scores) {
    check(`colour ${color} fresh score is −89`, s === -89, s);
  }
}

// ---------------------------------------------------------------------------
console.log(failed === 0 ? "\n✓ all checks passed" : `\n✗ ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
