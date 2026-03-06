/**
 * Board topologies — the ONLY place in the engine that knows about 3-D
 * shapes.
 *
 * Direct port of manim-chess/manim_chess/topology.py, generalised from
 * n×n to nf×nr.  Every topology overrides three small,
 * purely-mathematical primitives:
 *
 *   * `_wrap(f, r)`   — canonicalise (or reject) a file/rank pair
 *   * `_embed(u, v)`  — map continuous (u, v) ∈ [0,nf]×[0,nr] to ℝ³
 *   * `_periodic`     — (wrap_files, wrap_ranks) tuple
 *
 * Everything else — square corner generation, shortest-path deltas,
 * ray casting for sliding pieces — is implemented once in the base.
 * Adding a Möbius or Klein-bottle board is ~20 lines.
 *
 * Coordinate conventions (identical to the Python source)
 * --------------------------------------------------------
 * * `(file, rank)` are 0-indexed integers; file ∈ [0,nf), rank ∈ [0,nr).
 * * `file` increases left→right (a, b, c, …).
 * * `rank` increases towards the opponent.
 * * Continuous embedding domain is [0,nf] × [0,nr]; square (f, r)
 *   occupies the patch [f, f+1] × [r, r+1] and its centre is at
 *   (f + 0.5, r + 0.5).
 *
 * Why `nf`/`nr` and not just `n`
 * ------------------------------
 * The original Python was square-boards-only.  For rectangular boards
 * nearly every `n` in this file is axis-specific:
 *
 *   * Cylinder tube radius derives from **nf** (files wrap — the arc
 *     length around the tube is the file-axis circumference).
 *   * Cylinder height derives from **nr** (ranks stack linearly).
 *   * Torus tube radius from **nf** (poloidal), major radius from
 *     **nr** (toroidal).
 *   * Pawn promotion rank is **nr − 1**, not n − 1.
 *
 * There is no single `n` that works for all of these.  The old `.n`
 * property is deliberately absent so any stale caller gets a compile
 * error rather than silently using the wrong axis.
 */

import type { Square, Vec3 } from "./types";

// ---------------------------------------------------------------------------
//  tiny vector helpers (no three.js dep)
// ---------------------------------------------------------------------------

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
const normalize = (v: Vec3): Vec3 => {
  const n = norm(v);
  return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : [0, 0, 1];
};
const scale = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

// ---------------------------------------------------------------------------
//  Base class
// ---------------------------------------------------------------------------

export abstract class BoardTopology {
  /** Number of files (board width, a..z). */
  readonly nf: number;
  /** Number of ranks (board height, 1..nr). */
  readonly nr: number;

  /** How finely to sample each polygon edge for curved patches.
   *  1 = four-vertex quad (flat boards); larger = smooth patches. */
  readonly samplesPerEdge: number = 1;

  /** (wrap_files, wrap_ranks). */
  protected abstract readonly _periodic: readonly [boolean, boolean];

  /** Sign of cross(∂u, ∂v) relative to the outward surface normal.
   *  See Python docstring — set to -1 if pieces appear sunk into
   *  the surface. */
  protected readonly _normalSign: 1 | -1 = 1;

  constructor(nf: number, nr: number = nf) {
    if (nf < 2 || nr < 2) {
      throw new Error(`Board must be at least 2×2 (got ${nf}×${nr})`);
    }
    this.nf = nf;
    this.nr = nr;
  }

  /** Identifier for serialization ("flat", "cylinder", "torus", …). */
  abstract readonly id: string;

  /** Read access to periodicity for downstream consumers (e.g. pawn
   *  promotion needs to know whether the rank axis has a boundary). */
  get periodic(): readonly [boolean, boolean] {
    return this._periodic;
  }

  // ----------------------------------------------------- abstract primitives

  /** Canonicalise a raw (possibly out-of-range) coordinate pair.
   *  Return null if the coordinate is off-board. */
  protected abstract _wrap(f: number, r: number): Square | null;

  /** Map continuous (u, v) ∈ [0,nf]×[0,nr] to a point in ℝ³. */
  protected abstract _embed(u: number, v: number): Vec3;

  // ===================================================== derived helpers

  /** Public re-export of `_embed` for the renderer.
   *  Kept separate from the protected _embed so subclasses can still
   *  call _embed internally without name-shadowing gymnastics. */
  embed(u: number, v: number): Vec3 {
    return this._embed(u, v);
  }

  *squares(): Generator<Square> {
    for (let r = 0; r < this.nr; r++) {
      for (let f = 0; f < this.nf; f++) {
        yield [f, r];
      }
    }
  }

  /** 0 = dark, 1 = light.  a1 is dark by convention. */
  squareColour(sq: Square): 0 | 1 {
    return ((sq[0] + sq[1]) & 1) as 0 | 1;
  }

  // ----------------------------------------------------------- game stepping

  /** Move one step of size (df, dr) from `sq`, respecting wrapping.
   *  Returns null if the result is off-board along a non-periodic axis. */
  step(sq: Square, df: number, dr: number): Square | null {
    return this._wrap(sq[0] + df, sq[1] + dr);
  }

  /** Yield squares along a ray (df, dr) until an edge (or `maxSteps`)
   *  is reached.  Never yields the starting square.
   *
   *  Default `maxSteps` cap on periodic boards
   *  -----------------------------------------
   *  The old square-board code used `n-1`, which is exactly right for
   *  an axis-aligned slider on an n×n torus (loops back after n steps,
   *  so n-1 reaches every other square once).  On a rectangular torus
   *  that's wrong for diagonals: a (1,1) slider on an 8×12 board loops
   *  after lcm(8,12) = 24 steps, not after max(8,12)-1 = 11.
   *
   *  We use `nf * nr` as the cap — an upper bound on any ray's cycle
   *  length (it's the total number of squares, and no non-degenerate
   *  ray visits a square twice).  The self-return check on the next
   *  line cuts the loop short at the actual cycle length, so this is
   *  just a safety net against an infinite loop if someone breaks
   *  `_wrap`.  In practice `sliderRangeOverrides` caps every slider
   *  to single digits and this default never matters. */
  *ray(
    sq: Square,
    df: number,
    dr: number,
    maxSteps: number | null = null,
  ): Generator<Square> {
    const limit = maxSteps ?? this.nf * this.nr;
    let cur = sq;
    for (let i = 0; i < limit; i++) {
      const nxt = this.step(cur, df, dr);
      if (nxt === null || (nxt[0] === sq[0] && nxt[1] === sq[1])) return;
      yield nxt;
      cur = nxt;
    }
  }

  // ----------------------------------------------------- rendering: geometry

  /** 3-D position of the centre of a square (where pieces live). */
  squareCentre(sq: Square): Vec3 {
    return this._embed(sq[0] + 0.5, sq[1] + 0.5);
  }

  /** Outward-pointing unit surface normal at the square centre.
   *  Finite-differenced from the embedding. */
  squareNormal(sq: Square): Vec3 {
    return this.normalAt(sq[0] + 0.5, sq[1] + 0.5);
  }

  /** Outward unit normal at arbitrary continuous (u, v). */
  normalAt(u: number, v: number): Vec3 {
    const eps = 1e-4;
    const du = sub(this._embed(u + eps, v), this._embed(u - eps, v));
    const dv = sub(this._embed(u, v + eps), this._embed(u, v - eps));
    const n = cross(du, dv);
    return normalize(scale(n, this._normalSign));
  }

  /** Unit tangent in the direction of increasing rank at `sq`.
   *  This is the direction white pawns advance. */
  squareForward(sq: Square): Vec3 {
    const u0 = sq[0] + 0.5;
    const v0 = sq[1] + 0.5;
    const eps = 1e-4;
    const dv = sub(this._embed(u0, v0 + eps), this._embed(u0, v0 - eps));
    return normalize(dv);
  }

  /**
   * How far a flat tangent plane of half-extent `h` can dip *below*
   * the surface, worst-case across the whole board.
   *
   * A piece glyph is a flat quad that lives in the tangent plane at
   * its tile centre.  On a convex surface that's fine — the tangent
   * plane sits entirely above the surface.  But in a saddle region
   * (e.g. the inner ring of a torus) one principal curvature is
   * concave and the tangent plane dips below along that axis.  The
   * depth of the dip at distance `h` from the contact point is the
   * sagitta:
   *
   *       ρ − √(ρ² − h²)         (ρ = radius of concave curvature)
   *
   * The renderer adds this to PIECE_LIFT so glyph edges clear the
   * shell.  Base class returns 0 — no concave curvature on flat or
   * cylinder (both principal curvatures are ≥ 0 from the outward
   * side).  Override on topologies with saddle regions.
   *
   * This is a *render* hint living in an *engine* class, which is
   * normally a smell.  It stays here because the answer is a pure
   * function of the embedding parameters (R, r) that the topology
   * already owns — the renderer has no business knowing those.
   */
  sagittaClearance(_halfExtent: number): number {
    return 0;
  }

  // ------------------------------------------------------ rendering: paths

  /** (Possibly wrapped) displacement (du, dv) from src-centre to
   *  dst-centre that has minimum length in the (u, v) domain.
   *  This is what gives piece animations the correct "round-the-back"
   *  movement on cylinders and tori. */
  shortestDelta(src: Square, dst: Square): [number, number] {
    let du = dst[0] - src[0];
    let dv = dst[1] - src[1];
    // Each axis wraps by its own period.  On a square board these were
    // the same number; on a rectangular torus they aren't.
    if (this._periodic[0]) {
      const p = this.nf;
      du = ((du + p / 2) % p + p) % p - p / 2;
    }
    if (this._periodic[1]) {
      const p = this.nr;
      dv = ((dv + p / 2) % p + p) % p - p / 2;
    }
    return [du, dv];
  }

  /** Return a callable t ↦ ℝ³ (t ∈ [0,1]) tracing the
   *  topologically-shortest movement from src to dst along the surface.
   *  `lift` adds a cosine-shaped bump along the normal so pieces arc
   *  over instead of sliding through each other. */
  pathParametric(
    src: Square,
    dst: Square,
    lift: number = 0.15,
  ): (t: number) => Vec3 {
    const [du, dv] = this.shortestDelta(src, dst);
    const u0 = src[0] + 0.5;
    const v0 = src[1] + 0.5;
    const n = this.squareNormal(src);
    return (t: number): Vec3 => {
      const p = this._embed(u0 + t * du, v0 + t * dv);
      const h = lift * Math.sin(Math.PI * t);
      return add(p, scale(n, h));
    };
  }
}

// ===========================================================================
//  Concrete topologies
// ===========================================================================

/** Ordinary chessboard: no wrapping, flat embedding in the z=0 plane.
 *  Centred on origin. */
export class FlatTopology extends BoardTopology {
  readonly id = "flat";
  override readonly samplesPerEdge = 1;
  protected readonly _periodic = [false, false] as const;

  protected _wrap(f: number, r: number): Square | null {
    if (f >= 0 && f < this.nf && r >= 0 && r < this.nr) return [f, r];
    return null;
  }

  protected _embed(u: number, v: number): Vec3 {
    return [u - this.nf / 2, v - this.nr / 2, 0];
  }
}

/** Cylindrical chessboard: files wrap, ranks don't.
 *  Files parameterise the circumference — tube radius is `nf/(2π)` so
 *  one full loop of files is exactly `nf` units of arc length, keeping
 *  tiles visually ~square regardless of how many ranks you stack on.
 *  Cylinder axis is the world y-axis; rank increases along +y. */
export class CylinderTopology extends BoardTopology {
  readonly id = "cylinder";
  override readonly samplesPerEdge = 4;
  protected readonly _periodic = [true, false] as const;
  protected override readonly _normalSign = -1;

  readonly radius: number;

  constructor(nf: number, nr: number = nf, radius?: number) {
    super(nf, nr);
    // Radius derives from the FILE count — that's the wrapping axis.
    // An 8×12 cylinder has the same tube as an 8×6 cylinder, just
    // taller.
    this.radius = radius ?? nf / (2 * Math.PI);
  }

  protected _wrap(f: number, r: number): Square | null {
    if (r < 0 || r >= this.nr) return null;
    const p = this.nf;
    return [((f % p) + p) % p, r];
  }

  protected _embed(u: number, v: number): Vec3 {
    const theta = (2 * Math.PI * u) / this.nf;
    return [
      this.radius * Math.cos(theta),
      v - this.nr / 2,
      this.radius * Math.sin(theta),
    ];
  }
}

/** Toroidal chessboard: both files and ranks wrap.
 *  Files parameterise the poloidal direction (around the tube);
 *  ranks parameterise the toroidal direction (around the hole). */
export class TorusTopology extends BoardTopology {
  readonly id = "torus";
  override readonly samplesPerEdge = 3;
  protected readonly _periodic = [true, true] as const;
  protected override readonly _normalSign = -1;

  readonly R: number; // major radius (toroidal)
  readonly r: number; // tube radius (poloidal)

  constructor(nf: number, nr: number = nf, R?: number, r?: number) {
    super(nf, nr);

    // Tube radius from nf: files wrap around the tube, so 2πr = nf
    // gives unit-length tiles poloidally.
    this.r = r ?? nf / (2 * Math.PI);

    // Major radius from nr: ranks wrap around the hole, so 2πR = nr
    // gives unit-length tiles toroidally *at the tube's centreline*.
    //
    // But that only works when nr is large enough relative to nf.
    // If R ≤ r the torus self-intersects (the hole closes up) and
    // normals go haywire.  We clamp R to at least 2.2r — the same
    // fudge factor the old square-board code used, which gives a
    // donut with a visible-but-not-gaping hole and no visible
    // self-intersection.
    //
    //   nf=8, nr=8  → R_natural = 1.27, clamped to 2.80  (same as old)
    //   nf=8, nr=20 → R_natural = 3.18, wins over clamp  (square-ish tiles!)
    //   nf=12, nr=6 → R_natural = 0.95, clamped to 4.20  (thin tube, big hole)
    this.R = R ?? Math.max(nr / (2 * Math.PI), 2.2 * this.r);
  }

  protected _wrap(f: number, r: number): Square | null {
    const pf = this.nf;
    const pr = this.nr;
    return [((f % pf) + pf) % pf, ((r % pr) + pr) % pr];
  }

  protected _embed(u: number, v: number): Vec3 {
    const phi = (2 * Math.PI * u) / this.nf;   // poloidal (files)
    const theta = (2 * Math.PI * v) / this.nr; // toroidal (ranks)
    const ring = this.R + this.r * Math.cos(phi);
    return [
      ring * Math.cos(theta),
      ring * Math.sin(theta),
      this.r * Math.sin(phi),
    ];
  }

  override sagittaClearance(h: number): number {
    // On the inner equator (phi=π), the toroidal principal curvature
    // is concave with radius R − r.  The poloidal curvature is convex
    // everywhere (radius r), so it doesn't contribute to clipping.
    //
    // Glyphs extend in the rank direction = toroidal direction —
    // exactly the concave axis.  So this matters.
    //
    // For nf=nr=8 defaults: R−r ≈ 1.53, h=0.35 → sagitta ≈ 0.040.
    // PIECE_LIFT is 0.03 — hence the visible clip.
    const rho = this.R - this.r;
    if (rho <= 0) return this.r; // degenerate self-intersecting torus
    if (h >= rho) return rho;    // glyph wider than the throat, clamp
    return rho - Math.sqrt(rho * rho - h * h);
  }
}

// ---------------------------------------------------------------------------
//  Factory — construct a topology from a BoardDefinition
// ---------------------------------------------------------------------------

import type { BoardDefinition } from "../schemas";

export function buildTopology(def: BoardDefinition): BoardTopology {
  const p = def.topologyParams ?? {};
  const nf = def.n;
  // `m` is optional in the schema so pre-N×M exports (bare `{n: 8}`)
  // still load as 8×8.
  const nr = def.m ?? def.n;
  switch (def.topology) {
    case "flat":
      return new FlatTopology(nf, nr);
    case "cylinder":
      return new CylinderTopology(nf, nr, p.radius);
    case "torus":
      return new TorusTopology(nf, nr, p.R, p.r);
    case "mobius":
      // TODO v1.1 — Möbius class.  Same 3-override pattern as the others.
      throw new Error("Möbius topology not yet implemented");
  }
}
