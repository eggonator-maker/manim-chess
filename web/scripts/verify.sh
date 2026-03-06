#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Standing verification harness.
#
# Wraps typecheck + smoke + build + a handful of grep-lints for patterns
# this codebase has learned the hard way are wrong.  Run after any change;
# should always exit 0 on a clean tree.
#
# The grep-lints use an "expected hit count" idiom rather than trying to
# perfectly distinguish code from comments: we know how many benign hits
# exist today (all in comments warning against the pattern), and the lint
# fails if a NEW hit appears.  Adding a genuine new warning-comment means
# bumping the expected count here with a note — a one-line cost that keeps
# the lint from needing a real parser.
#
# Dev-server checks are soft: if the container isn't up, those checks
# skip rather than fail.  The hard checks (typecheck, smoke, build) don't
# need it.
# ---------------------------------------------------------------------------
set -euo pipefail

# Run from web/ regardless of where the script was invoked.  dirname
# of $0 gets us to scripts/, .. gets us to web/.  The Stop hook has a
# relative-path-resolved-against-CWD problem, so callers may `cd` back
# to repo root afterward — that's on them, not us.
cd "$(dirname "$0")/.."

FAIL=0
say()  { printf '\033[1m%s\033[0m\n' "$*"; }
pass() { printf '  \033[32mok\033[0m  %s\n' "$*"; }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAIL=1; }
skip() { printf '  \033[33mskip\033[0m %s\n' "$*"; }

# -- grep-lint helper ------------------------------------------------
# expect_hits PATTERN EXPECTED_N WHY
# Greps src/ for PATTERN, counts hits, compares to EXPECTED_N.
# More hits = someone added a new instance and didn't bump the count.
# Fewer hits = someone deleted a warning comment (or fixed it so the
# comment is stale) — also worth flagging so the count here stays true.
expect_hits() {
  local pat=$1 want=$2 why=$3
  # -r recursive, -E extended regex, --include scopes to TS/TSX only.
  # `|| true` because grep exits 1 on zero matches and we want to
  # count that as 0, not abort under set -e.
  local got
  got=$(grep -rE --include='*.ts' --include='*.tsx' "$pat" src/ | wc -l | tr -d ' ' || true)
  if [[ "$got" == "$want" ]]; then
    pass "lint: $why ($got hits, all known-benign)"
  else
    fail "lint: $why — expected $want hits, got $got"
    grep -rnE --include='*.ts' --include='*.tsx' "$pat" src/ | sed 's/^/       /' || true
  fi
}

# ===========================================================================
say "[1/5] typecheck"
if npm run --silent typecheck; then
  pass "tsc --noEmit"
else
  fail "tsc --noEmit"
fi

# ===========================================================================
say "[2/5] engine smoke  (pure-TS, no DOM, no React)"
# smoke.ts prints its own pass/fail lines; we only care about the
# process exit code and the final tally.
if OUT=$(npx tsx scripts/smoke.ts 2>&1); then
  pass "$(echo "$OUT" | tail -1)"
else
  fail "smoke.ts exited non-zero"
  echo "$OUT" | tail -20 | sed 's/^/       /'
fi

# ===========================================================================
say "[3/5] grep-lints  (hard-won anti-patterns)"

# --- 8-digit hex ----------------------------------------------------
# THREE.Color only parses 3/6-digit RGB.  An 8-digit RGBA hex parse-
# fails, logs a warning, and — sneakily — leaves the Color at its
# constructor default, opaque white.  The one known hit is a history
# note in a comment in Pieces3D.tsx explaining exactly that.
expect_hits '#[0-9a-fA-F]{8}' 1 \
  "no 8-digit hex (THREE.Color can't parse RGBA)"

# --- matrix + matrixAutoUpdate=false --------------------------------
# R3F applies Matrix4 props via .copy(), which does NOT set
# matrixWorldNeedsUpdate.  With autoUpdate off, matrixWorld is never
# recomposed → renders correctly on frame 1 (R3F force-cascades at
# mount), then silently freezes.  All 5 known hits are in comments
# (Pieces3D.tsx ×2, geometry.ts ×3) warning against this.  The word
# is rare enough that a plain substring grep is fine; no need to
# regex-match the exact prop form.
expect_hits 'matrixAutoUpdate' 5 \
  "no matrixAutoUpdate=false (R3F matrixWorld freeze)"

# --- fillOpacity on troika Text -------------------------------------
# Tried fillOpacity={0} for stroke-only chess glyphs; outline alone
# at width 0.04 merges fine features into blobs.  The one known hit
# is the comment in Pieces3D.tsx documenting that failed experiment.
# If someone re-adds it, this fires before they commit.
expect_hits 'fillOpacity' 1 \
  "no fillOpacity on chess glyphs (outline-only is unreadable)"

# --- JS modulo on negative numbers ----------------------------------
# Python `%` and JS `%` disagree on sign: -1 % 8 is 7 in Python, -1
# in JS.  Every file/rank wrap needs the `((x % n) + n) % n` dance.
# This lint can't catch every bad modulo, but it CAN catch the naive
# `[fr] % n` pattern on a variable that's plausibly a coordinate.
# Zero expected — all current wrap sites use the helper or the idiom.
# (Advisory: low-confidence lint.  If a legit hit appears, bump with
# a note rather than fight the regex.)
expect_hits '\[[fr]\][[:space:]]*%[[:space:]]*[nN]' 0 \
  "no naive modulo on file/rank indices"

# ===========================================================================
say "[4/5] prod build"
if OUT=$(npm run --silent build 2>&1); then
  # Pull the gzip size out of vite's summary line.  Fragile against
  # vite output format changes, but it's cosmetic — the real check is
  # the exit code above.
  GZ=$(echo "$OUT" | grep -oE 'gzip: [0-9.]+ kB' | tail -1 || echo "?")
  pass "vite build ($GZ)"
else
  fail "vite build"
  echo "$OUT" | tail -10 | sed 's/^/       /'
fi

# ===========================================================================
say "[5/5] dev-server live check  (soft — skips if container down)"
DEV_URL="http://localhost:5192"

if curl -sf -o /dev/null --max-time 2 "$DEV_URL"; then
  # Container is up.  Fetch the patched file as Vite serves it —
  # this is the transpiled output (JSX → createElement, comments
  # stripped), so we're checking what the BROWSER actually runs,
  # not what's on disk.
  SERVED=$(curl -sf "$DEV_URL/src/view3d/Pieces3D.tsx")

  # Regression-guards for the two-bug Pieces3D fix; delete this
  # block once both have been manually confirmed in-browser.
  #
  #   Bug 1: glyph colours.  Evolved through three wrong states:
  #          (a) color="#00000000" → parse-fail → opaque white fill
  #              for BOTH armies → white pieces washed out, black
  #              pieces readable-but-wrong-colour.
  #          (b) fillOpacity=0 → stroke-only → outline merges fine
  #              features into blobs.
  #          (c) color="#fff" constant → same as (a) minus the
  #              console warning.
  #          Fix: color={fill} per-piece, outline in the opponent's
  #          colour.  `color: fill` in the transpiled prop object
  #          (not a string literal) proves fill is dynamic.
  #   Bug 2: erase brush dead in editor mode (troika Text raycast
  #          sat in front of the tile, pointerdown never armed the
  #          tap gesture).  Fix: raycast=()=>null on the Text mesh.
  if echo "$SERVED" | grep -qE 'color:\s*fill'; then
    pass "served: fill is per-piece (dynamic, not a string literal)"
  else
    fail "served: fill is NOT dynamic — constant-colour regression"
  fi
  if echo "$SERVED" | grep -q 'noRaycast'; then
    pass "served: raycast override present"
  else
    fail "served: raycast override MISSING"
  fi
  # Vite strips comments, so fillOpacity anywhere in the served
  # output means it's actual code, not the history note.
  if echo "$SERVED" | grep -q 'fillOpacity'; then
    fail "served: fillOpacity is back (glyph-blob regression)"
  else
    pass "served: fillOpacity absent from transpiled output"
  fi

  # And the GPOS/GSUB filter in main.tsx is still wired up.
  MAIN=$(curl -sf "$DEV_URL/src/main.tsx")
  if echo "$MAIN" | grep -q 'unsupported GPOS'; then
    pass "served: Typr console.debug filter present"
  else
    fail "served: Typr filter MISSING (boot-time debug spam returns)"
  fi
else
  skip "dev server not responding at $DEV_URL"
fi

# ===========================================================================
echo
if [[ $FAIL -eq 0 ]]; then
  say "✓ all checks passed"
  exit 0
else
  say "✗ FAILURES above"
  exit 1
fi
