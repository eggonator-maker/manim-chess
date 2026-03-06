/**
 * The visible board surface — one depth-tested mesh per tile.
 *
 * Port of board.py:_make_shell.  manim uses ParametricSurface patches
 * bundled in an SGroup; we use one <mesh> per tile with hand-built
 * BufferGeometry (see geometry.ts for why).
 *
 * Each tile mesh is also a **click target**.  R3F's pointer events are
 * backed by three.js's own Raycaster against the actual mesh geometry,
 * so on a cylinder a click on the front of the tube hits file 0 and not
 * file 4 behind it — for free.  We don't need to port manim's manual
 * `_pick_tile` ray-caster.
 *
 * The tap-vs-drag disambiguation lives in CameraRig.tsx — this
 * component just raises "a pointer went down on square X" and
 * "a pointer came up on square X" events; the rig decides whether the
 * gesture was a tap or the start of an orbit.
 */

import { useMemo } from "react";
import * as THREE from "three";
import type { ThreeEvent } from "@react-three/fiber";
import { sqKey, type Square } from "../engine/types";
import { useGameStore } from "../store/gameStore";
import { theme } from "../styles/theme";
import { buildTileGeometry } from "./geometry";

interface BoardShellProps {
  onTilePointerDown: (sq: Square, e: ThreeEvent<PointerEvent>) => void;
  onTilePointerUp: (sq: Square, e: ThreeEvent<PointerEvent>) => void;
}

export function BoardShell({
  onTilePointerDown,
  onTilePointerUp,
}: BoardShellProps) {
  const topology = useGameStore((s) => s.topology);

  // Geometry is expensive to build and only changes when the topology
  // itself changes (new preset loaded).  Memo on topology reference.
  const tiles = useMemo(() => {
    const out: Array<{
      sq: Square;
      geo: THREE.BufferGeometry;
      light: boolean;
    }> = [];
    for (const sq of topology.squares()) {
      out.push({
        sq,
        geo: buildTileGeometry(topology, sq),
        light: topology.squareColour(sq) === 1,
      });
    }
    return out;
  }, [topology]);

  // Share materials across all tiles of the same colour.  Port of
  // manim's _TILE_SHADING = (0.25, 0.05, 0.2): low specular so the
  // checker pattern doesn't get blown out by the key light.
  const [lightMat, darkMat] = useMemo(() => {
    const make = (color: string) =>
      new THREE.MeshStandardMaterial({
        color,
        roughness: 0.8,
        metalness: 0.05,
        side: THREE.DoubleSide, // see the inside of the cylinder/torus too
      });
    return [make(theme.lightTile), make(theme.darkTile)];
  }, []);

  return (
    <group name="board-shell">
      {tiles.map(({ sq, geo, light }) => (
        <mesh
          key={sqKey(sq)}
          geometry={geo}
          material={light ? lightMat : darkMat}
          // Store the square on the mesh so the raw three.js
          // intersection record (if anyone ever needs it) is
          // self-describing.
          userData={{ square: sq }}
          onPointerDown={(e) => {
            // R3F fires pointer events on EVERY mesh the ray
            // intersects, front to back.  We only want the nearest —
            // stopPropagation prevents the back-of-cylinder tile from
            // also receiving the event.
            e.stopPropagation();
            onTilePointerDown(sq, e);
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
            onTilePointerUp(sq, e);
          }}
        />
      ))}
    </group>
  );
}
