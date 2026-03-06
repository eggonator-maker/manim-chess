# 3D Alternative-Geometry Chess — Frontend Plan

> Port of `/manim-chess` to **React + R3F + Zustand + Vite**, with a
> view-layer-independent engine so the same game logic runs on web,
> React Native, or anything else that can consume TypeScript.

---

## 1. The one hard rule: layer isolation

The manim codebase already gets this right — its `topology.py` / `state.py`
/ `rules.py` triplet never imports `manimlib`. We preserve that invariant
and **formalise** it into a compile-time-enforced boundary:

```
┌──────────────────────────────────────────────────────────────────┐
│  src/engine/**          PURE TypeScript. Zero imports from       │
│                         react, three, @react-three/*, zustand,   │
│                         or the DOM. Returns number[] not         │
│                         THREE.Vector3. This directory can be     │
│                         dropped into a React Native project      │
│                         unchanged.                               │
├──────────────────────────────────────────────────────────────────┤
│  src/store/**           Zustand. Imports engine. Owns a          │
│                         GameState instance. Exposes actions      │
│                         (selectSquare, applyMove, undo,          │
│                         loadGameRecord). ALSO portable — zustand │
│                         runs on RN.                              │
├──────────────────────────────────────────────────────────────────┤
│  src/api/**             Mock server boundary. Exposes            │
│                         fetchLegalMoves(req) / validateMove(req) │
│                         as async functions. Today they just call │
│                         the local engine; tomorrow they POST to  │
│                         a websocket. The store talks to this,    │
│                         NOT to the engine directly, for moves    │
│                         that would be server-authoritative.      │
├──────────────────────────────────────────────────────────────────┤
│  src/view3d/**          R3F. NOT portable. Reads from store,     │
│  src/view2d/**          dispatches store actions. Never touches  │
│                         GameState internals.                     │
└──────────────────────────────────────────────────────────────────┘
```

**Lint enforcement** (post-MVP): an eslint `no-restricted-imports` rule on
`src/engine/**` blocking `three`, `react`, `@react-three/*`.

---

## 2. Engine port (`src/engine/`)

Direct port of the four pure-logic files. All numpy → plain `number[]`.

| manim file    | TS file          | Key changes                                                                                                            |
|---------------|------------------|------------------------------------------------------------------------------------------------------------------------|
| `topology.py` | `topology.ts`    | `Vec3 = [number,number,number]`. `_embed` / `_wrap` / `step` / `ray` / `squareCentre` / `squareNormal` / `squareForward` / `shortestDelta` / `pathParametric`. Three concrete classes: `FlatTopology`, `CylinderTopology`, `TorusTopology`. |
| `state.py`    | `state.ts`       | `GameState` is a **plain object**, not a class — makes Zustand snapshots / immer trivially cheap. `applyMove(state, mv) → { nextState, undoRecord }` is a pure function.                  |
| `rules.py`    | `rules.ts`       | `RuleSet` with `_slide` / `_hop` helpers and per-piece generators. `movesFrom`, `legalMoves`, `isInCheck`, `gameOver`. For MVP the generators are **hardcoded** (switch on `pieceTypeId`) — the expressive JSON-driven engine is v2. |
| `notation.py` | `notation.ts`    | `squareName`, `parseUci`, `moveToUci`. SAN parsing deferred to v2.                                                    |
| —             | `serialization.ts` | `exportGameRecord(store) → GameRecordJSON`, `importGameRecord(json) → { topology, ruleset, state, moveLog }`.         |
| —             | `types.ts`       | Shared TS types. `Square`, `Vec3`, `Color`, `PieceTypeId`, `Piece`, `CandidateMove`.                                  |

**Deliberate immutability choice:** manim's `GameState.apply()` mutates
in place because manim is an imperative renderer. We're in React land;
the store will do `set({ gameState: applyMove(get().gameState, mv).next })`
and every downstream component re-renders off reference equality.

---

## 3. Schema design (`src/schemas/`)

Four JSON-Schema documents. See `../docs/SCHEMAS.md` for the full rationale;
summary:

| Schema                 | Purpose                                                                                        |
|------------------------|------------------------------------------------------------------------------------------------|
| `piece.schema.json`    | One piece type: id, display name, glyphs, **movement patterns** (slide / leap / compound), royal flag, orientation mode, promotion config. |
| `board.schema.json`    | Topology id + size `n` + topology-specific params (radius, R, r). Also `maxSliderRange` overrides (the manim `RuleSet(max_range=…)` knob). |
| `position.schema.json` | Starting placements. Each placement is `{ square, pieceTypeId, color, orientation? }`. Orientation defaults to "white=+rank, black=−rank" but can be overridden per-piece (needed on Möbius / Klein where "forward" is ambiguous after a wrap). |
| `game.schema.json`     | The export format. Bundles one `board`, one piece-set, one starting `position`, and a move log in UCI. Round-trippable. |

**Movement expressiveness** — the schema supports (but MVP doesn't yet
validate) these movement atoms:

| Atom      | Parameters                                | Covers                                      |
|-----------|-------------------------------------------|---------------------------------------------|
| `slide`   | `vectors[]`, `maxRange`, `can[]`          | B, R, Q, nightrider, limited-range variants |
| `leap`    | `vectors[]`, `can[]`                      | N, K, fairy leapers (camel, zebra, …)       |
| `compound`| `[atom, atom, …]`                         | Amazon (Q+N), chancellor (R+N)              |

`can` ∈ `{"move", "capture"}` subset — a pawn's forward push is
`{can: ["move"]}` and its diagonal is `{can: ["capture"]}`. No separate
"pawn" atom needed.

**Conditionals** for first-move-bonus / en-passant / castling are in the
schema as an `if` clause on each atom, but **deliberately unimplemented in
the MVP validator** — the six standard pieces get hardcoded generators,
and the JSON is consumed only for glyphs + orientation + royal-flag.

---

## 4. State management (`src/store/`)

One Zustand store, `gameStore`, exactly mirroring the selection state
machine from `interactive.py`:

```ts
interface GameStore {
  // --- engine-owned --------------------------------------------------
  topology: BoardTopology;
  ruleset: RuleSet;
  gameState: GameState;            // immutable snapshot
  moveLog: PlayedMove[];
  gameOver: "checkmate" | "stalemate" | null;

  // --- selection FSM (local only, never sent to server) --------------
  selected: Square | null;
  legalDests: Map<SquareKey, CandidateMove>;  // populated on select

  // --- UI --------------------------------------------------------------
  viewMode: "2d" | "3d";
  isAnimating: boolean;            // click-immunity guard, as in manim

  // --- actions --------------------------------------------------------
  selectSquare(sq: Square): void;  // → calls api.fetchLegalMoves
  clickSquare(sq: Square): void;   // full click FSM: select / move / reselect / cancel
  applyMove(cand: CandidateMove): void;  // → calls api.validateMove, then commits
  undo(): void;
  newGame(preset?: GameRecordJSON): void;
  loadGameRecord(json: GameRecordJSON): void;
  exportGameRecord(): GameRecordJSON;
  setViewMode(m: "2d" | "3d"): void;
}
```

The `clickSquare` action is a straight port of
`InteractiveChess.on_mouse_press` — same four branches:

1. Nothing selected + clicked own piece → select
2. Selected + clicked legal dest → move
3. Selected + clicked other own piece → reselect
4. Anything else → deselect

---

## 5. Mock API (`src/api/`)

```ts
// The "server" interface. Today: thin wrappers around engine.
// Tomorrow: WebSocket to a real server.

export async function fetchLegalMoves(req: {
  gameId: string;
  square: Square;
}): Promise<CandidateMove[]>;

export async function validateMove(req: {
  gameId: string;
  origin: Square;
  destination: Square;
  promotion?: PieceTypeId;
}): Promise<{ ok: true; result: PlayedMove } | { ok: false; reason: string }>;
```

The mock impl just reaches into the local engine. There's an artificial
`await sleep(0)` so the calling code is already written against an
async boundary and doesn't need rewiring when the real server shows up.

---

## 6. 3D View (`src/view3d/`) — R3F

### Board geometry

manim builds the board from `ParametricSurface` patches, one per tile.
Three.js equivalent is `ParametricGeometry` (from `three-stdlib`).
`BoardShell.tsx` builds **one `BufferGeometry` per tile** using
`topology.embed(u,v)` as the surface function, then colours each mesh
from the manim palette:

| Element        | Colour     | Source                       |
|----------------|------------|------------------------------|
| Light tile     | `#E8D5B5`  | `board.py:_LIGHT_TILE`       |
| Dark tile      | `#8B6F47`  | `board.py:_DARK_TILE`        |
| White piece    | `#FFFFFF`  | `board.py:_WHITE_FILL`       |
| Black piece    | `#2D2D2D`  | `board.py:_BLACK_FILL`       |
| Quiet-move dot | `#FFFF00` (yellow) | `board.py:YELLOW`    |
| Capture ring   | `#FC6255` (red)    | `board.py:RED`       |
| Selection ring | `#58C4DD` (blue)   | `interactive.py:BLUE`|
| Scene bg       | `#000000`  | manim default                |

`MeshStandardMaterial` with low specular (`roughness: 0.8`,
`metalness: 0.05`) ≈ manim's `_TILE_SHADING = (0.25, 0.05, 0.2)`.

### Pieces

manim renders unicode glyphs as stroke-only `Text` mobjects, oriented by
the `(right, forward, normal)` frame at each square. We port this
exactly using `@react-three/drei`'s `<Text>` (troika-three-text):

- Glyph from the piece definition JSON (`♔♕♖♗♘♙`)
- `outlineWidth + outlineColor` for the stroke-only look
- Orientation matrix built from `topology.squareNormal` +
  `topology.squareForward` + piece colour (black faces `−forward`)
- Lifted `0.03 * scale` along the outward normal so it clears the shell

### Highlights

`Highlights3D.tsx` reads `store.legalDests` and renders:
- `<Circle>` filled yellow, r=0.10 for quiet moves
- `<Ring>` red, r=0.28 for captures
- `<Ring>` blue, r=0.32 on the selected square

Each is oriented to the local normal — a straight port of
`board.py:highlight_legal`.

### Camera — the hard part

`@react-three/drei` `<OrbitControls>` out of the box captures **all**
pointer events. On desktop the manim solution was "hold `d` to orbit,
plain click = select". That works but is undiscoverable. On touch
there's no modifier key at all.

**Our solution — tap-vs-drag disambiguation:**

```
┌─────────────────────────────────────────────────────────┐
│  pointerdown on a tile mesh                             │
│    → remember (x, y, t, squareHit)                      │
│    → DO NOT stopPropagation — let OrbitControls arm     │
│                                                          │
│  pointermove                                            │
│    → if moved > 6px, set dragged=true                   │
│      (OrbitControls is already orbiting; let it)        │
│                                                          │
│  pointerup                                              │
│    → if !dragged && dt < 300ms → it was a tap           │
│      → store.clickSquare(squareHit)                     │
│      → controlsRef.current.reset() to undo the tiny     │
│         orbit drift that happened during the tap        │
│    → else it was a drag — do nothing, orbit already     │
│      happened                                           │
└─────────────────────────────────────────────────────────┘
```

This is implemented in a small `<PickPlane>` wrapper component that
decorates every tile mesh. The 6px / 300ms thresholds are tuned for
mobile — generous enough that a slightly shaky finger still registers
as a tap.

**Touch multi-finger** is handled by OrbitControls itself:
- One-finger drag → rotate (or tap-to-select via the above)
- Two-finger pinch → zoom
- Two-finger drag → pan

`enableDamping` is **off** in the MVP because it makes the tap-reset
visibly snap. We'll restore it in v2 with a smarter reset.

### Why we *don't* port the ray-picker

`interactive.py:_pick_tile` casts a ray manually because manimgl's event
system hands you a world-space point, not a hit record. R3F's pointer
events are **backed by three.js's own `Raycaster`** against the actual
mesh geometry — `onPointerDown={(e) => e.object.userData.square}` just
works, including on the back of a cylinder (nearest intersection wins
automatically). Free upgrade.

---

## 7. 2D View (`src/view2d/`)

Straight SVG `<rect>` grid. Pieces are unicode `<text>` elements.
Same palette, same store selectors, same `clickSquare` dispatch.

This view is the **RN portability hedge** — an SVG chess board ports to
`react-native-svg` almost line-for-line, while R3F-on-native
(expo-three) is a much bigger lift.

For periodic topologies in 2D we render **ghost tiles** one rank/file
past each wrapping edge (dimmed), so a rook threatening to wrap is
visually obvious. This is the standard cylinder-chess diagram convention.

---

## 8. Import / Export

Three buttons in the top-right:

| Button         | Action                                                                 |
|----------------|------------------------------------------------------------------------|
| **Load Preset**| Dropdown of `src/presets/*.json`                                       |
| **Import**     | `<input type=file accept="application/json">` → `store.loadGameRecord`|
| **Export**     | `store.exportGameRecord()` → blob → `<a download>`                    |

The export bundles **everything** — board definition, piece definitions,
starting position, move log — so a single `.json` file is a complete,
replayable game.

---

## 9. MVP cut-line

**IN for MVP:**
- ✅ Three topologies (flat, cylinder, torus) playable in 3D
- ✅ 2D view for flat topology (wrapping ghosts for cyl/torus)
- ✅ Click-to-select → highlight → click-to-move, full check/mate detection
- ✅ Undo, new game
- ✅ Six standard pieces, rules hardcoded in `engine/rules.ts`
- ✅ Per-piece orientation from JSON (so Möbius pawns work when added)
- ✅ Import/export JSON game records
- ✅ Shipped presets: flat-8×8, cylinder-8×8, torus-8×8-offset
- ✅ OrbitControls with tap-vs-drag, desktop + touch
- ✅ Mock async API for legal-move / validate-move

**OUT of MVP (schema supports, engine doesn't):**
- ❌ JSON-driven movement generators (hardcoded switch for now)
- ❌ Custom piece types beyond the standard six
- ❌ En-passant, castling-rights tracking (same scope as manim-chess)
- ❌ SAN parsing
- ❌ Move animation (pieces teleport — `pathParametric` is ported and
  ready, but wiring it to `react-spring` is a v1.1 task)
- ❌ Starting-position *editor* (you edit JSON by hand and import)
- ❌ Möbius / Klein topologies (but adding one is ~30 lines, same as manim)

---

## 10. File tree

```
web/
├── package.json
├── vite.config.ts
├── tsconfig.json
├── index.html
├── docs/
│   ├── PLAN.md           ← this file
│   └── SCHEMAS.md        ← schema rationale + examples
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── engine/           ← portable
│   │   ├── types.ts
│   │   ├── topology.ts
│   │   ├── state.ts
│   │   ├── rules.ts
│   │   ├── notation.ts
│   │   └── serialization.ts
│   ├── schemas/
│   │   ├── piece.schema.json
│   │   ├── board.schema.json
│   │   ├── position.schema.json
│   │   ├── game.schema.json
│   │   └── index.ts
│   ├── store/
│   │   └── gameStore.ts
│   ├── api/
│   │   └── mockApi.ts
│   ├── view3d/
│   │   ├── Board3D.tsx
│   │   ├── BoardShell.tsx
│   │   ├── Pieces3D.tsx
│   │   ├── Highlights3D.tsx
│   │   └── CameraRig.tsx
│   ├── view2d/
│   │   └── Board2D.tsx
│   ├── ui/
│   │   ├── HUD.tsx
│   │   ├── MoveLog.tsx
│   │   └── ImportExport.tsx
│   ├── styles/
│   │   ├── theme.ts
│   │   └── app.css
│   └── presets/
│       ├── standard-pieces.json
│       ├── flat-8x8.json
│       ├── cylinder-8x8.json
│       └── torus-8x8.json
```
