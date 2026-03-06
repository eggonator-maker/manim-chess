/**
 * Three.js geometry construction for the board shell.
 *
 * Port of board.py:_make_shell — each tile becomes its own small mesh
 * (sharp boundaries, no vertex-colour bleed) sampled from
 * topology.embed(u, v).
 *
 * We build BufferGeometry by hand rather than using three-stdlib's
 * ParametricGeometry, because:
 *   * ParametricGeometry lives in examples/jsm and pulling it in
 *     increases bundle size for ~20 lines of trivial index arithmetic
 *   * building by hand makes the u/v → embed mapping explicit, which
 *     is the one place a future debugger will be looking when tile
 *     seams don't line up
 *
 * Normals are computed analytically from topology.normalAt() rather
 * than via three's computeVertexNormals(), so they're exact even at
 * low sample counts.
 */

import * as THREE from "three";
import type { BoardTopology } from "../engine/topology";
import type { Square, Vec3 } from "../engine/types";

const v3 = (v: Vec3) => new THREE.Vector3(v[0], v[1], v[2]);

/**
 * Decomposed transform — position + orientation.
 *
 * We return this rather than a bare `Matrix4` because of a nasty
 * interaction between R3F's `matrix={...}` prop and three's
 * `matrixAutoUpdate=false`:
 *
 *   R3F applies a Matrix4 prop via `instance.matrix.copy(value)`.
 *   `.copy()` does NOT set `matrixWorldNeedsUpdate`.  With
 *   `matrixAutoUpdate=false`, three's render loop never recomposes
 *   `matrixWorld` from `matrix` — so the new position never reaches
 *   the screen.
 *
 * It works on the very first frame after Canvas mounts (R3F forces
 * a full matrixWorld cascade once on startup) and then silently
 * freezes.  That's exactly the bug we hit: initial pieces appear
 * fine, moved pieces vanish.
 *
 * `position` + `quaternion` props with the default `matrixAutoUpdate`
 * avoid the whole problem — three composes the matrix itself every
 * frame, from the authoritative source.
 */
export interface Frame {
  readonly position: readonly [number, number, number];
  readonly quaternion: readonly [number, number, number, number];
}

// Scratch objects — decompose() needs a target for scale even though
// we always produce unit-scale frames.  Module-scope so we don't
// allocate three throwaway objects per piece per render.
const _scratchPos = new THREE.Vector3();
const _scratchQuat = new THREE.Quaternion();
const _scratchScale = new THREE.Vector3();

function decompose(m: THREE.Matrix4): Frame {
  m.decompose(_scratchPos, _scratchQuat, _scratchScale);
  return {
    position: [_scratchPos.x, _scratchPos.y, _scratchPos.z],
    quaternion: [_scratchQuat.x, _scratchQuat.y, _scratchQuat.z, _scratchQuat.w],
  };
}

/**
 * Build one tile's geometry.  Returns a (samplesPerEdge+1)² vertex grid
 * triangulated into 2·samplesPerEdge² triangles.
 *
 * The grid spans the (u, v) domain [f, f+1] × [r, r+1] — exactly one
 * tile's worth.  At samplesPerEdge=1 you get a 2×2 grid = 2 triangles
 * = a flat quad (perfect for flat boards).  Cylinder uses 4; torus 3.
 */
export function buildTileGeometry(
  topo: BoardTopology,
  sq: Square,
): THREE.BufferGeometry {
  const [f, r] = sq;
  // +1 so the patch seams are shared between adjacent tiles — no
  // visible cracks at the boundaries.
  const grid = Math.max(2, topo.samplesPerEdge + 1);

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // Build the vertex grid row-major.
  for (let j = 0; j < grid; j++) {
    const v = r + j / (grid - 1);
    for (let i = 0; i < grid; i++) {
      const u = f + i / (grid - 1);
      const p = topo.embed(u, v);
      const n = topo.normalAt(u, v);
      positions.push(p[0], p[1], p[2]);
      normals.push(n[0], n[1], n[2]);
    }
  }

  // Two triangles per grid cell, CCW winding when seen from the
  // outward-normal side (so backface culling works).
  for (let j = 0; j < grid - 1; j++) {
    for (let i = 0; i < grid - 1; i++) {
      const a = j * grid + i;
      const b = a + 1;
      const c = a + grid;
      const d = c + 1;
      indices.push(a, b, d, a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * Build the orientation frame for a piece on `sq`.
 *
 * Port of board.py:_orient_frame.  The glyph's local axes map to:
 *   +x → right-hand direction along the file axis
 *   +y → the piece's forward direction (toward the opponent)
 *   +z → outward surface normal
 *
 * For white, forward = +rank; for black, forward = −rank.  On a
 * cylinder this means the two armies visibly face each other along
 * the tube.
 *
 * Returns a decomposed {position, quaternion} — see Frame docblock
 * above for why not a raw Matrix4.
 */
export function pieceFrame(
  topo: BoardTopology,
  sq: Square,
  facing: readonly [number, number],
  lift: number,
): Frame {
  const n = v3(topo.squareNormal(sq));
  let fwd = v3(topo.squareForward(sq));

  // The piece's `facing` vector is in board (file, rank) space.
  // (0, +1) = "face +rank" = topology's squareForward direction.
  // (0, -1) = "face -rank" = negated.  (±1, 0) would be facing along
  // the file axis — not used by standard pawns but supported for
  // Möbius corner cases.
  if (facing[1] < 0) fwd.negate();
  // TODO v1.1: handle non-axial facings via a proper 2D rotation of
  // the tangent plane.  For MVP both armies face ±rank exclusively.

  // Gram-Schmidt: project out the normal component so fwd lies in the
  // tangent plane even on curved surfaces.
  fwd.sub(n.clone().multiplyScalar(fwd.dot(n))).normalize();
  if (fwd.lengthSq() < 1e-12) fwd.set(0, 1, 0);

  const right = new THREE.Vector3().crossVectors(fwd, n);

  const centre = v3(topo.squareCentre(sq));
  centre.addScaledVector(n, lift);

  // Basis matrix with translation in the fourth column, then
  // decompose to position+quaternion for R3F consumption.
  const m = new THREE.Matrix4().makeBasis(right, fwd, n).setPosition(centre);
  return decompose(m);
}

/**
 * Build a flat-on-surface orientation for highlight markers.
 * Port of the `z_to_vector(normal)` + lift pattern in
 * board.py:highlight_legal.
 */
export function markerFrame(
  topo: BoardTopology,
  sq: Square,
  lift: number,
): Frame {
  const n = v3(topo.squareNormal(sq));
  const centre = v3(topo.squareCentre(sq));
  centre.addScaledVector(n, lift);

  // Build any orthonormal basis whose +z is `n`.  The in-plane axes
  // don't matter for circular markers.  We already HAVE the
  // quaternion directly here, no matrix round-trip needed.
  const zAxis = new THREE.Vector3(0, 0, 1);
  const q = new THREE.Quaternion().setFromUnitVectors(zAxis, n);
  return {
    position: [centre.x, centre.y, centre.z],
    quaternion: [q.x, q.y, q.z, q.w],
  };
}
