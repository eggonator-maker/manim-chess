# Schema Design — Rationale & Examples

> The schemas below are designed for **maximum expressiveness** so that
> a future JSON-driven rule validator can handle fairy pieces, custom
> capture mechanics, and exotic board conditions without schema changes.
>
> **The MVP validator does NOT interpret most of this.** It reads piece
> `id` and dispatches to a hardcoded generator. The schema is still
> consumed at runtime — glyphs, orientation flag, royal flag, and
> board params are live — it's specifically the `movement[]` array
> that's write-only in MVP.

---

## Core insight from manim-chess

Every piece in standard chess decomposes into exactly **two** movement
primitives (see `rules.py:_slide` / `rules.py:_hop`):

| Primitive | Semantics                                                       | Std pieces    |
|-----------|-----------------------------------------------------------------|---------------|
| **slide** | Walk a ray `(df, dr)` one step at a time; stop at first blocker; capture the blocker iff enemy. | B, R, Q       |
| **leap**  | Jump directly to `(f+df, r+dr)`; ignore intermediate squares; capture iff the landing square holds an enemy. | N, K          |

The pawn is **not** a third primitive — it's two **restricted** leaps:
a `{can: ["move"]}` leap forward and a `{can: ["capture"]}` leap
diagonally. The double-push is a conditional extra leap.

So our atom language is: `{ slide | leap } × { directionVectors } ×
{ moveOnly | captureOnly | both } × { optionalCondition }`.

Anything built from these atoms will validate trivially against the
topology's `step()` / `ray()` interface — which is the whole point.

---

## 1. Piece Definition Schema

### Movement atom

```ts
type MovementAtom = {
  /** "slide" walks a ray; "leap" jumps to a fixed offset. */
  kind: "slide" | "leap";

  /**
   * Unit step vectors in (file, rank) space.
   * For pieces with orientation === "forward", these are expressed in
   * the piece's *local* frame — (0, +1) is always "my forward" — and
   * the engine rotates them by the piece's facing direction before
   * calling topology.step(). For orientation === "none" the vectors
   * are in board frame and colour-invariant.
   */
  vectors: [number, number][];

  /**
   * For slides only. Max steps along each ray.
   * null → topology default (n−1, which prevents self-looping).
   * Ignored for leaps.
   */
  range?: number | null;

  /**
   * Which resolutions this atom permits.
   *   ["move"]           — can land on empty squares only (pawn push)
   *   ["capture"]        — can land on enemy squares only (pawn diag)
   *   ["move","capture"] — either (everything else)
   */
  can: ("move" | "capture")[];

  /**
   * Gate. If present, this atom is only active when the condition holds.
   * MVP recognises "initialPosition" only; everything else is a no-op.
   */
  if?: MovementCondition;

  /**
   * Squares (in the same local frame as `vectors`) that must be empty
   * for this atom to fire. Used for the pawn double-push: the
   * intermediate square must be clear.
   */
  requiresEmpty?: [number, number][];
};

type MovementCondition =
  | { type: "initialPosition" }        // piece hasn't moved yet
  | { type: "rank"; value: number }    // piece stands on this absolute rank
  | { type: "custom"; id: string };    // escape hatch for engine plugins
```

### Capture resolution

Standard chess has one capture mechanic: "move to the square, remove the
occupant". For fairy chess and future variants we allow per-piece override:

```ts
type CaptureResolution =
  | { type: "replace" }      // default. Move to dest, remove occupant.
  | {
      type: "displace";      // e.g. en-passant generalisation:
      offset: [number, number];  //   captured piece is at dest+offset,
    }                        //   NOT at dest itself.
  | { type: "ranged" };      // rifle chess: remove target, DON'T move.
                             //   (atom must have can: ["capture"])
```

### Protection

"Can this piece be captured?" — for atomic / annihilation variants where
some pieces are immune, or where capturing them has side effects.

```ts
type Protection =
  | { type: "none" }         // default. Fully capturable.
  | { type: "immune" }       // can never be removed (useful for demos).
  | { type: "royal" }        // capturing this piece = game over.
                             //   (isRoyal flag below is a shorthand)
```

### Full piece definition

```ts
interface PieceDefinition {
  /** Short stable identifier. By convention: single uppercase letter
      for standard pieces, multi-char for customs ("NR" = nightrider). */
  id: string;

  /** Human-readable name. */
  name: string;

  /** Unicode glyph per colour. */
  glyphs: { white: string; black: string };

  /**
   * Movement atom list. A piece may move via ANY of its atoms on a
   * given turn (union, not sequence). The queen is one slide atom
   * with 8 vectors; the amazon is [queenSlide, knightLeap].
   */
  movement: MovementAtom[];

  /**
   * "none"    → piece is rotationally symmetric (N, B, R, Q, K).
   *             Movement vectors are in board frame.
   * "forward" → piece has a facing direction (pawns).
   *             Movement vectors are in LOCAL frame — (0,+1) is
   *             "my forward" — and the engine rotates them by the
   *             piece's `facing` before stepping.
   *
   * The per-piece-instance facing is stored in the POSITION schema,
   * not here, because the same pawn-type faces different ways on
   * different squares on a Möbius board.
   */
  orientation: "none" | "forward";

  /**
   * Is this the piece whose capture / entrapment ends the game?
   * RuleSet.isInCheck() scans for pieces with this flag.
   * You can have zero (no check concept — e.g. racing kings) or
   * multiple (tandem chess) royal pieces.
   */
  isRoyal: boolean;

  /** See CaptureResolution above. MVP: only "replace" supported. */
  captureResolution?: CaptureResolution;

  /** See Protection above. MVP: only "none" supported. */
  protection?: Protection;

  /**
   * If set, reaching a boundary rank triggers replacement.
   * "rank" is resolved against the piece's facing — "last" means
   * rank n−1 for white-facing, rank 0 for black-facing. On a torus
   * (no rank boundary) promotion simply never triggers.
   */
  promotion?: {
    rank: "last" | number;
    options: string[];    // pieceTypeIds the player may promote to
  };
}
```

### Example: the standard pawn

```json
{
  "id": "P",
  "name": "Pawn",
  "glyphs": { "white": "♙", "black": "♟" },
  "orientation": "forward",
  "isRoyal": false,
  "movement": [
    { "kind": "leap", "vectors": [[0, 1]],           "can": ["move"] },
    { "kind": "leap", "vectors": [[-1, 1], [1, 1]],  "can": ["capture"] },
    { "kind": "leap", "vectors": [[0, 2]],           "can": ["move"],
      "if": { "type": "initialPosition" },
      "requiresEmpty": [[0, 1]] }
  ],
  "promotion": { "rank": "last", "options": ["Q", "R", "B", "N"] }
}
```

### Example: a nightrider (slides along knight-moves)

```json
{
  "id": "NR",
  "name": "Nightrider",
  "glyphs": { "white": "🨄", "black": "🨊" },
  "orientation": "none",
  "isRoyal": false,
  "movement": [
    { "kind": "slide",
      "vectors": [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]],
      "range": null,
      "can": ["move", "capture"] }
  ]
}
```

---

## 2. Board Definition Schema

```ts
interface BoardDefinition {
  /** Display name. */
  name: string;

  /**
   * Topology selector. Closed set for now — adding a new topology
   * means adding a new class in engine/topology.ts AND a new string
   * here. There's no "topology-as-JSON" because topologies are
   * parameterised *functions* (the _embed map), not data.
   */
  topology: "flat" | "cylinder" | "torus" | "mobius";

  /** Board size. Both axes are n (square boards only for now). */
  n: number;

  /**
   * Topology-specific geometric parameters.
   * flat     → {}
   * cylinder → { radius?: number }        (default n/2π)
   * torus    → { R?: number; r?: number } (major/minor radii)
   * mobius   → { R?: number; stripWidth?: number }
   */
  topologyParams?: Record<string, number>;

  /**
   * Per-piece-type slide-range caps. Port of RuleSet(max_range=…).
   * On a torus an unbounded bishop hits half the board; capping to
   * 3 or 4 makes the game playable.
   */
  sliderRangeOverrides?: Record<string /* pieceTypeId */, number>;

  /**
   * Piece types with suppressed move-gen. Port of RuleSet(disabled=…).
   * They stay on the board but freeze — useful for demo positions.
   */
  disabledPieces?: string[];
}
```

---

## 3. Position Schema

This is where **per-piece orientation** lives — the whole reason the
user asked for it. On a flat board "white pawns face +rank, black pawns
face −rank" is implicit. On a Möbius strip a pawn that walks around
once comes back facing the other way, so we have to track it explicitly.

```ts
interface PositionDefinition {
  /** Whose turn is it at ply 0. */
  turn: "white" | "black";

  placements: Placement[];
}

interface Placement {
  /** (file, rank) — 0-indexed. */
  square: [number, number];

  /** Matches a PieceDefinition.id. */
  pieceTypeId: string;

  color: "white" | "black";

  /**
   * Only meaningful when the piece's definition has
   * orientation === "forward".
   *
   * (df, dr) unit-ish vector in board coordinates. (0, 1) = "face
   * toward increasing rank", (0, -1) = "face toward decreasing rank".
   * Engine normalises to one of the four axial directions.
   *
   * Default: (0, 1) for white, (0, -1) for black.
   *
   * On a Möbius strip you might have a white pawn at (3, 5) with
   * facing (0, -1) because it's been around the loop once.
   */
  facing?: [number, number];

  /**
   * Has this piece moved yet? Consumed by movement atoms with
   * `if: { type: "initialPosition" }`. Default false.
   *
   * When importing a mid-game position you'd set this true for
   * every piece that isn't on its start square.
   */
  hasMoved?: boolean;
}
```

---

## 4. Game Record Schema — the export format

This is what the "Export" button produces and the "Import" button
consumes. One file, one complete replayable game.

```ts
interface GameRecord {
  /** Schema version for forward compat. */
  version: 1;

  /** Arbitrary metadata. */
  meta?: {
    title?: string;
    createdAt?: string;     // ISO 8601
    players?: { white?: string; black?: string };
  };

  /** Full board definition — not a reference. The record is self-contained. */
  board: BoardDefinition;

  /** Full piece-type catalog used in this game. */
  pieces: PieceDefinition[];

  /** Starting position. */
  start: PositionDefinition;

  /**
   * Move log in UCI long-algebraic: "e2e4", "e7e8q".
   * Position-independent, so the loader doesn't have to re-validate
   * against a running RuleSet to replay.
   */
  moves: string[];

  /** Terminal state, if reached. */
  result?: "checkmate" | "stalemate" | "in-progress";
}
```

### Round-trip guarantee

`exportGameRecord(store)` → write file → close tab → open tab →
`importGameRecord(file)` puts you at the **exact same position** with
the exact same move history and undo stack.

---

## Design decisions — FAQ

**Q: Why not JSON-Schema `$ref` between the four files?**
They'll be bundled into the game record anyway. The separate files
exist so you can ship a **preset catalog** — `standard-pieces.json`
used by five different board presets without duplication.

**Q: Why (df, dr) vectors and not compass directions?**
Compass directions are meaningless on a torus — "north" from `(0, 7)`
is `(0, 0)`, which is south of everything else. Vectors in
(file, rank) space are what `topology.step()` consumes directly.

**Q: Why is "royal" both a `protection` type AND a separate `isRoyal` flag?**
`isRoyal` is a shorthand — the 99% case. `protection.type: "royal"` is
there for completeness (and so the enum is exhaustive).

**Q: Why no "castling" atom?**
Castling is king-moves-two + rook-teleports-behind. It doesn't fit the
atom model — it moves **two** pieces. It's a game-rule, not a piece-rule,
and belongs in a future `BoardDefinition.specialMoves[]` list alongside
en-passant. The manim codebase punts on it too (see
`state.py:_UndoRecord.castle_rook` — it's handled as a side-effect of
a king double-step, not as a generated move).
