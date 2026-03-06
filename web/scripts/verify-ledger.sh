#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Temp verification for the leaderboard/ledger feature.
#
# verify.sh covers typecheck+smoke+build+grep-lints.  This adds the
# feature-specific checks on top:
#   - new files exist and are served by the dev container
#   - store wiring is actually IN the transpiled output
#   - localStorage keys are distinct (no accidental clobbering)
#   - legacy preset migration keeps the preset
#
# Delete when the feature's been confirmed in-browser.
# ---------------------------------------------------------------------------
set -euo pipefail
cd "$(dirname "$0")/.."

FAIL=0
say()  { printf '\033[1m%s\033[0m\n' "$*"; }
pass() { printf '  \033[32mok\033[0m  %s\n' "$*"; }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAIL=1; }
skip() { printf '  \033[33mskip\033[0m %s\n' "$*"; }

# ===========================================================================
say "[A] run standing harness first"
if ./scripts/verify.sh >/tmp/verify.out 2>&1; then
  N=$(grep -oE '[0-9]+ ok' /tmp/verify.out | head -1 || echo "?")
  pass "verify.sh (typecheck + smoke + lints + build)"
else
  fail "verify.sh — base harness broken, aborting"
  tail -30 /tmp/verify.out | sed 's/^/       /'
  exit 1
fi

# ===========================================================================
say "[B] localStorage key hygiene"
# Three keys now live in localStorage; if any two collide the last-
# loaded module silently wins and the other's data evaporates on the
# next write.  Grep all three out and assert they're distinct.
KEYS=$(grep -rhoE 'geometry-chess:[a-z-]+' src/store/ | sort -u)
NKEYS=$(echo "$KEYS" | wc -l | tr -d ' ')
if [[ "$NKEYS" == "3" ]]; then
  pass "3 distinct storage keys:"
  echo "$KEYS" | sed 's/^/         /'
else
  fail "expected 3 distinct storage keys, got $NKEYS"
  echo "$KEYS" | sed 's/^/         /'
fi

# ===========================================================================
say "[C] legacy-preset migration (author field)"
# A preset saved before today has no `author` key.  readCustomPresets
# must default it to "" rather than dropping the preset from the
# library.  Can't hit real localStorage from Node, so stub `globalThis
# .localStorage` and call the real reader.
#
# NB: `tsx -e` compiles to CJS regardless of package.json "type",
# which bans top-level await.  Wrap in an async IIFE.  (smoke.ts gets
# away with it because it's a .ts FILE → honours package.json ESM.)
if npx tsx -e '(async () => {
  const OLD = JSON.stringify([{
    id: "cp-old", name: "pre-ledger preset",
    createdAt: "2025-01-01T00:00:00.000Z",
    record: { version: 1, board: { name: "x", topology: "flat", n: 8 },
              pieces: [], start: { turn: "white", placements: [] },
              moves: [] },
    /* no author key — this is the whole point */
  }]);
  (globalThis as any).localStorage = {
    getItem: (k: string) => k === "geometry-chess:custom-presets" ? OLD : null,
    setItem: () => {}, removeItem: () => {},
  };
  const { readCustomPresets } = await import("./src/store/customPresets");
  const ps = readCustomPresets();
  if (ps.length !== 1) throw new Error(`lost the preset: ${ps.length}`);
  if (ps[0].author !== "") throw new Error(`author not defaulted: ${JSON.stringify(ps[0].author)}`);
  if (ps[0].name !== "pre-ledger preset") throw new Error(`name corrupted`);
  console.log("  migrated:", JSON.stringify({ id: ps[0].id, author: ps[0].author }));
})().catch(e => { console.error(e.message); process.exit(1); })
' 2>&1 | sed 's/^/     /'; then
  pass "pre-ledger preset survives with author defaulted to empty string"
else
  fail "legacy preset migration dropped or corrupted the preset"
fi

# ===========================================================================
say "[D] winner-derivation pins"
# The winner formula in _commitMove is the one line in this feature
# that can be SILENTLY wrong.  smoke.ts covers white-wins; do the
# mirror here so a sign flip breaks at least one of the two.  Also
# do a stalemate to pin winner=null.
if npx tsx -e '(async () => {
  const { Color } = await import("./src/engine/types");
  const { useGameStore } = await import("./src/store/gameStore");
  const S = useGameStore;

  // --- black delivers mate ----------------------------------------
  // WK a1, BK a3, BQ h2 → ...Qb2#.  Mirror of the smoke-test setup.
  S.getState().newGame("flat", 8, 8);
  S.getState().setEditorMode(true);
  S.getState().clearBoard();
  S.getState().setEditorBrush({ typeId: "K", color: Color.WHITE });
  S.getState().paintSquare([0, 0]);
  S.getState().setEditorBrush({ typeId: "K", color: Color.BLACK });
  S.getState().paintSquare([0, 2]);
  S.getState().setEditorBrush({ typeId: "Q", color: Color.BLACK });
  S.getState().paintSquare([7, 1]);
  S.getState().setTurn(Color.BLACK);
  S.getState().setEditorMode(false);
  await S.getState().clickSquare([7, 1]);
  await S.getState().clickSquare([1, 1]);
  const g1 = S.getState().gameLog[0];
  if (S.getState().gameOver !== "checkmate")
    throw new Error(`not mate: ${S.getState().gameOver}`);
  if (g1.winner !== "black")
    throw new Error(`black delivered mate but winner=${g1.winner}`);

  // --- stalemate → winner null ------------------------------------
  // WK a8, BK c5, BQ b2 → ...Qb6 stalemate.  White king boxed in:
  // a7 (Q), b8 (Q), b7 (Q+K), can'\''t stay on a8 (not in check).
  S.getState().newGame("flat", 8, 8);
  S.getState().setEditorMode(true);
  S.getState().clearBoard();
  S.getState().setEditorBrush({ typeId: "K", color: Color.WHITE });
  S.getState().paintSquare([0, 7]);
  S.getState().setEditorBrush({ typeId: "K", color: Color.BLACK });
  S.getState().paintSquare([2, 4]);
  S.getState().setEditorBrush({ typeId: "Q", color: Color.BLACK });
  S.getState().paintSquare([1, 1]);
  S.getState().setTurn(Color.BLACK);
  S.getState().setEditorMode(false);
  await S.getState().clickSquare([1, 1]);
  await S.getState().clickSquare([1, 5]);
  const g2 = S.getState().gameLog[0];
  if (S.getState().gameOver !== "stalemate")
    throw new Error(`not stalemate: ${S.getState().gameOver}`);
  if (g2.winner !== null)
    throw new Error(`stalemate but winner=${g2.winner}`);
  if (g2.result !== "stalemate")
    throw new Error(`result=${g2.result}`);

  // --- insufficient material → winner null, logged ----------------
  // K vs K+R, white takes the rook → K vs K → dead.  Verifies the
  // auto-log fires for the THIRD game-over reason too (not just the
  // two original ones) and that it lands in the ledger as a draw.
  // BK h8, BR h1, WK g3 → Kxh1.  Kings are >2 apart so the capture
  // is legal.
  S.getState().newGame("flat", 8, 8);
  S.getState().setEditorMode(true);
  S.getState().clearBoard();
  S.getState().setEditorBrush({ typeId: "K", color: Color.BLACK });
  S.getState().paintSquare([7, 7]);
  S.getState().setEditorBrush({ typeId: "R", color: Color.BLACK });
  S.getState().paintSquare([7, 0]);
  S.getState().setEditorBrush({ typeId: "K", color: Color.WHITE });
  S.getState().paintSquare([6, 2]);
  S.getState().setTurn(Color.WHITE);
  S.getState().setEditorMode(false);
  const before3 = S.getState().gameLog.length;
  await S.getState().clickSquare([6, 2]);
  await S.getState().clickSquare([7, 1]);  // Kg2 (not the rook yet)
  // Hmm, g2 is not h1.  Let me go straight: WK on g2 already.
  // Actually re-setup is cleaner than threading a multi-ply game.
  S.getState().newGame("flat", 8, 8);
  S.getState().setEditorMode(true);
  S.getState().clearBoard();
  S.getState().setEditorBrush({ typeId: "K", color: Color.BLACK });
  S.getState().paintSquare([7, 7]);
  S.getState().setEditorBrush({ typeId: "R", color: Color.BLACK });
  S.getState().paintSquare([7, 0]);
  S.getState().setEditorBrush({ typeId: "K", color: Color.WHITE });
  S.getState().paintSquare([6, 1]);  // WK g2, adjacent to h1
  S.getState().setTurn(Color.WHITE);
  S.getState().setEditorMode(false);
  await S.getState().clickSquare([6, 1]);
  await S.getState().clickSquare([7, 0]);  // Kxh1
  const g3 = S.getState().gameLog[0];
  if (S.getState().gameOver !== "insufficient-material")
    throw new Error(`not insuf-mat: ${S.getState().gameOver}`);
  if (g3.winner !== null)
    throw new Error(`insuf-mat but winner=${g3.winner}`);
  if (g3.result !== "insufficient-material")
    throw new Error(`result=${g3.result}`);
  if (S.getState().gameLog.length !== before3 + 1)
    throw new Error(`not logged: ${S.getState().gameLog.length} vs ${before3}`);

  console.log("  black-mates: winner=" + g1.winner);
  console.log("  stalemate:   winner=" + g2.winner + ", result=" + g2.result);
  console.log("  insuf-mat:   winner=" + g3.winner + ", result=" + g3.result);
})().catch(e => { console.error(e.message); process.exit(1); })
' 2>&1 | sed 's/^/     /'; then
  pass "black-mates → winner=black; stalemate → null; insuf-mat → null"
else
  fail "winner derivation broken for non-white-mate outcomes"
fi

# ===========================================================================
say "[E] export bakes players into meta"
if npx tsx -e '(async () => {
  const { useGameStore } = await import("./src/store/gameStore");
  const S = useGameStore;
  S.getState().setPlayer("white", "carol");
  S.getState().setPlayer("black", "dave");
  const out = S.getState().exportGameRecord();
  if (out.meta?.players?.white !== "carol")
    throw new Error(`meta.players.white = ${out.meta?.players?.white}`);
  if (out.meta?.players?.black !== "dave")
    throw new Error(`meta.players.black = ${out.meta?.players?.black}`);

  // Clear seats → export should NOT have meta.players (keep old
  // exports byte-identical).
  S.getState().setPlayer("white", "");
  S.getState().setPlayer("black", "");
  const out2 = S.getState().exportGameRecord();
  if (out2.meta?.players !== undefined)
    throw new Error(`empty seats still wrote meta.players`);
  console.log("  named:   " + JSON.stringify(out.meta?.players));
  console.log("  unnamed: meta.players = " + out2.meta?.players);
})().catch(e => { console.error(e.message); process.exit(1); })
' 2>&1 | sed 's/^/     /'; then
  pass "meta.players written iff at least one seat is named"
else
  fail "export meta.players wiring broken"
fi

# ===========================================================================
say "[F] restart action — the New button's back end"
# Two branches: preset games rebuild from the factory (presetKey
# survives, size spinners stay live); custom positions reload from
# record.start (presetKey stays null, you get YOUR position back,
# not DEFAULT_PRESET).  The second case is the one that'd regress
# silently — "New Game" quietly replacing your custom setup with
# the standard start is the kind of bug you only notice three
# moves in.
if npx tsx -e '(async () => {
  const { Color } = await import("./src/engine/types");
  const { useGameStore } = await import("./src/store/gameStore");
  const S = useGameStore;

  // --- preset path: play a move, restart, check presetKey kept ----
  S.getState().newGame("cylinder", 8, 8);
  const m = (await import("./src/engine/rules")).RuleSet;  // warm import
  await S.getState().clickSquare([0, 1]);  // select a2 pawn
  await S.getState().clickSquare([0, 3]);  // a2-a4
  if (S.getState().moveLog.length !== 1)
    throw new Error(`move did not land: ${S.getState().moveLog.length}`);
  S.getState().restart();
  if (S.getState().moveLog.length !== 0)
    throw new Error(`restart did not clear moveLog`);
  if (S.getState().presetKey !== "cylinder")
    throw new Error(`restart lost presetKey: ${S.getState().presetKey}`);
  if (S.getState().gameState.pieces.size !== 32)
    throw new Error(`restart did not restore start position`);

  // --- custom path: paint a position, exit editor, play, restart --
  S.getState().setEditorMode(true);
  S.getState().clearBoard();
  S.getState().setEditorBrush({ typeId: "K", color: Color.WHITE });
  S.getState().paintSquare([0, 0]);
  S.getState().setEditorBrush({ typeId: "K", color: Color.BLACK });
  S.getState().paintSquare([7, 7]);
  S.getState().setEditorBrush({ typeId: "Q", color: Color.WHITE });
  S.getState().paintSquare([3, 3]);
  S.getState().setTurn(Color.WHITE);
  S.getState().setEditorMode(false);  // bakes into record.start
  // Drop presetKey by round-tripping through loadGameRecord — same
  // effect as loading a saved custom preset.
  S.getState().loadGameRecord(S.getState().record);
  if (S.getState().presetKey !== null)
    throw new Error(`presetKey should be null, got ${S.getState().presetKey}`);
  // Play a move.
  await S.getState().clickSquare([3, 3]);
  await S.getState().clickSquare([3, 4]);  // Qd4-d5
  if (S.getState().moveLog.length !== 1)
    throw new Error(`custom-pos move did not land`);
  // Restart.  Should get OUR 3-piece position back, NOT the 32-piece
  // standard start.  This is the whole point of restart() vs newGame().
  S.getState().restart();
  if (S.getState().moveLog.length !== 0)
    throw new Error(`restart on custom did not clear moveLog`);
  if (S.getState().gameState.pieces.size !== 3)
    throw new Error(`restart on custom fell back to DEFAULT_PRESET! `
      + `got ${S.getState().gameState.pieces.size} pieces, expected 3`);
  if (S.getState().presetKey !== null)
    throw new Error(`restart on custom set presetKey: ${S.getState().presetKey}`);

  console.log("  preset restart: presetKey=cylinder, 32 pieces, 0 moves");
  console.log("  custom restart: presetKey=null, 3 pieces, 0 moves");
})().catch(e => { console.error(e.message); process.exit(1); })
' 2>&1 | sed 's/^/     /'; then
  pass "restart() keeps preset OR reloads custom start (not DEFAULT_PRESET)"
else
  fail "restart() broken — either lost presetKey or fell back to default"
fi

# ===========================================================================
say "[G] dev-server serves feature code  (soft — skips if down)"
DEV_URL="http://localhost:5192"

if curl -sf -o /dev/null --max-time 2 "$DEV_URL"; then
  # New files reachable.  Vite serves source by path; 200 on a .ts/
  # .tsx path means the file exists AND transpiles (syntax errors
  # 500 the request).
  for f in src/store/ledger.ts src/ui/Leaderboard.tsx; do
    if curl -sf -o /dev/null "$DEV_URL/$f"; then
      pass "served: /$f"
    else
      fail "NOT served: /$f"
    fi
  done

  # Store wiring — the auto-log branch.  Vite strips comments, so
  # finding `newGameLogId` in the transpiled store means the CALL is
  # there, not just the doc reference.
  STORE=$(curl -sf "$DEV_URL/src/store/gameStore.ts")
  if echo "$STORE" | grep -q 'newGameLogId'; then
    pass "served: gameStore calls newGameLogId (auto-log wired)"
  else
    fail "served: gameStore missing newGameLogId call"
  fi
  if echo "$STORE" | grep -q 'writeGameLog'; then
    pass "served: gameStore writes through to localStorage"
  else
    fail "served: writeGameLog import/call missing"
  fi

  # Leaderboard mounted in App.
  APP=$(curl -sf "$DEV_URL/src/App.tsx")
  if echo "$APP" | grep -q 'Leaderboard'; then
    pass "served: App.tsx mounts Leaderboard"
  else
    fail "served: App.tsx does NOT mount Leaderboard"
  fi

  # Author shows in preset library subtitle.
  PLIB=$(curl -sf "$DEV_URL/src/ui/PresetLibrary.tsx")
  if echo "$PLIB" | grep -q 'p.author'; then
    pass "served: PresetLibrary renders author"
  else
    fail "served: PresetLibrary missing author render"
  fi

  # Editor palette offers the author select.
  EPAL=$(curl -sf "$DEV_URL/src/ui/EditorPalette.tsx")
  if echo "$EPAL" | grep -q 'authorOptions'; then
    pass "served: EditorPalette has author <select>"
  else
    fail "served: EditorPalette missing author select"
  fi

  # New button wired to restart().
  IE=$(curl -sf "$DEV_URL/src/ui/ImportExport.tsx")
  if echo "$IE" | grep -q 'restart'; then
    pass "served: ImportExport wires restart()"
  else
    fail "served: ImportExport missing restart wiring"
  fi

  # Rules engine knows about insufficient-material.
  RULES=$(curl -sf "$DEV_URL/src/engine/rules.ts")
  if echo "$RULES" | grep -q 'insufficient-material'; then
    pass "served: rules.ts has insufficient-material"
  else
    fail "served: rules.ts missing insufficient-material"
  fi

  # HUD displays it.
  HUD=$(curl -sf "$DEV_URL/src/ui/HUD.tsx")
  if echo "$HUD" | grep -q 'insufficient-material'; then
    pass "served: HUD has insufficient-material branch"
  else
    fail "served: HUD missing insufficient-material display"
  fi
else
  skip "dev server not responding at $DEV_URL"
fi

# ===========================================================================
echo
if [[ $FAIL -eq 0 ]]; then
  say "✓ ledger feature verified"
  exit 0
else
  say "✗ FAILURES above"
  exit 1
fi
