/**
 * Legal-move overlays.  Port of board.py:highlight_legal.
 *
 * Three marker types, each aligned to the local surface normal and
 * lifted a hair above the shell so they win the depth test:
 *
 *   * blue ring on the selected square
 *   * yellow filled dot on each quiet-move destination
 *   * red ring on each capture destination
 *
 * The marker radii and colours are lifted verbatim from the manim
 * source (see theme.ts).
 */

import { useMemo } from "react";
import * as THREE from "three";
import { sqKey } from "../engine/types";
import { useGameStore } from "../store/gameStore";
import { MARKER, PIECE_LIFT, PIECE_SCALE, theme } from "../styles/theme";
import { markerFrame, type Frame } from "./geometry";

// Shared geometries — built once, reused across every marker.
// CircleGeometry / RingGeometry are in the xy plane with +z normal,
// which is exactly what markerFrame expects.
const quietGeo = new THREE.CircleGeometry(MARKER.quietRadius, 24);
const captureGeo = new THREE.RingGeometry(
  MARKER.captureRadius - 0.04,
  MARKER.captureRadius,
  32,
);
const selectGeo = new THREE.RingGeometry(
  MARKER.selectRadius - 0.04,
  MARKER.selectRadius,
  32,
);

const quietMat = new THREE.MeshBasicMaterial({
  color: theme.quietMove,
  transparent: true,
  opacity: 0.85,
  side: THREE.DoubleSide,
});
const captureMat = new THREE.MeshBasicMaterial({
  color: theme.captureMove,
  side: THREE.DoubleSide,
});
const selectMat = new THREE.MeshBasicMaterial({
  color: theme.selection,
  side: THREE.DoubleSide,
});

export function Highlights3D() {
  const topology = useGameStore((s) => s.topology);
  const selected = useGameStore((s) => s.selected);
  const legalDests = useGameStore((s) => s.legalDests);

  // Lift markers a touch higher than pieces so they render on top of
  // the glyph's bottom edge at glancing angles.  We need the same
  // sagitta clearance pieces get (otherwise the capture ring clips on
  // inner-ring torus squares just like the pieces used to) plus a bit
  // extra on top.  Markers are smaller than pieces — the capture ring
  // is the widest at 0.28 vs piece half-height 0.35 — so reusing the
  // piece-sized clearance is slightly generous.  Generous is correct
  // here; we want markers drawn on top of pieces, never tied.
  const lift =
    PIECE_LIFT * 1.5 + topology.sagittaClearance(PIECE_SCALE / 2);

  const markers = useMemo(() => {
    const out: Array<{
      key: string;
      frame: Frame;
      geo: THREE.BufferGeometry;
      mat: THREE.Material;
    }> = [];

    if (selected) {
      out.push({
        key: `sel-${sqKey(selected)}`,
        frame: markerFrame(topology, selected, lift),
        geo: selectGeo,
        mat: selectMat,
      });
    }

    for (const [destKey, cand] of legalDests) {
      const [f, r] = destKey.split(",").map(Number) as [number, number];
      const fr = markerFrame(topology, [f, r], lift);
      if (cand.capture) {
        out.push({ key: `cap-${destKey}`, frame: fr, geo: captureGeo, mat: captureMat });
      } else {
        out.push({ key: `quiet-${destKey}`, frame: fr, geo: quietGeo, mat: quietMat });
      }
    }

    return out;
  }, [topology, selected, legalDests, lift]);

  return (
    <group name="highlights">
      {markers.map(({ key, frame, geo, mat }) => (
        // Same position+quaternion story as Pieces3D.  Highlights
        // happened to work with the old matrix-prop approach because
        // markers fully unmount on deselect — no persisting-element
        // update path — but we're not leaving a known-broken pattern
        // in the tree for someone to copy-paste from.
        <mesh
          key={key}
          geometry={geo}
          material={mat}
          position={frame.position as [number, number, number]}
          quaternion={frame.quaternion as [number, number, number, number]}
          // Markers shouldn't intercept pointer events — they'd shadow
          // the tile underneath and break click-to-move.
          raycast={() => null}
        />
      ))}
    </group>
  );
}
