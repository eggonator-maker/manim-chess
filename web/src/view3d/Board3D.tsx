/**
 * Top-level 3D scene.  <Canvas> root + lighting + camera + all the
 * board sub-components.
 *
 * Lighting matches manim's default setup — one soft key light, one
 * weak fill, plus ambient so the dark side of a cylinder/torus isn't
 * pitch black.
 */

import { Canvas } from "@react-three/fiber";
import { useMemo } from "react";
import { useGameStore } from "../store/gameStore";
import { theme } from "../styles/theme";
import { BoardShell } from "./BoardShell";
import { CameraOverlay } from "./CameraOverlay";
import { CameraRig, useCameraRig } from "./CameraRig";
import { Highlights3D } from "./Highlights3D";
import { Pieces3D } from "./Pieces3D";

/**
 * Per-topology default camera position.  Port of the
 * `default_frame_orientation` class attrs in scenes.py — flat board
 * wants top-down, cylinder wants a ¾ view so you can see the wrap.
 *
 * Pullback scales with the larger dimension.  A 6×16 board is as tall
 * as a 16×16 board even though it's narrower, and the camera has to
 * sit far enough back to fit whichever axis dominates.  For cylinder/
 * torus the 3D bounding box also follows max(nf, nr) — cylinder height
 * is nr, cylinder diameter is nf/π ≈ nf/3, so nr usually dominates
 * unless the board is very wide and very short.
 */
function defaultCameraPos(
  topologyId: string,
  nf: number,
  nr: number,
): [number, number, number] {
  const s = Math.max(nf, nr);
  switch (topologyId) {
    case "flat":
      // Top-down, pulled back enough to see the whole board.
      return [0, 0, s * 1.4];
    case "cylinder":
      // ¾ orbit — see both the front face and the curvature.
      return [s * 0.9, s * 0.6, s * 0.9];
    case "torus":
      // Above and to the side, so the hole is visible.
      return [s * 0.7, s * 0.9, s * 0.8];
    default:
      return [0, 0, s * 1.4];
  }
}

export function Board3D() {
  const topology = useGameStore((s) => s.topology);

  const cameraPos = useMemo(
    () => defaultCameraPos(topology.id, topology.nf, topology.nr),
    [topology],
  );
  const boardExtent = Math.max(topology.nf, topology.nr);

  // cameraPos doubles as the overlay's "home" position.  The hook
  // stores it in a ref so resetView() always snaps to the CURRENT
  // topology's default, not whatever it was at first mount.  (That
  // said, the Canvas key below remounts everything on topology change
  // anyway — the ref machinery is belt-and-suspenders for the case
  // where someone later drops the key remount for a morph animation.)
  const {
    controlsRef,
    onTilePointerDown,
    onTilePointerUp,
    zoomBy,
    orbitBy,
    resetView,
  } = useCameraRig(cameraPos);

  // Fragment → Canvas and overlay are both DIRECT children of
  // .board-area and both pick up its `position: absolute; inset: 0`
  // rule.  Overlay comes second in source order so it stacks on top.
  // Its root is pointer-events:none; only the button panel opts back
  // in.  So tile clicks pass through, button clicks don't.
  return (
    <>
      <Canvas
        // Flat boards embed in the z=0 plane (topology.ts:FlatTopology).
        // Three's default is y-up; manim is z-up.  Setting `up` here
        // makes OrbitControls' "up" match the board's normal on flat
        // boards — without this, orbiting feels sideways.
        camera={{ position: cameraPos, up: [0, 0, 1], fov: 40 }}
        // `key` forces a full canvas remount on topology change.
        // Cheaper than trying to animate a flat board morphing into a
        // torus, and guarantees all cached geometries are rebuilt.
        // Both dimensions participate — spinning ranks from 8→10 on a
        // torus changes R, which invalidates every tile patch.
        key={`${topology.id}-${topology.nf}x${topology.nr}`}
        style={{ background: theme.background, touchAction: "none" }}
        // touchAction: none is critical on mobile — without it the
        // browser intercepts one-finger drag as a page scroll before
        // OrbitControls ever sees it.
      >
        {/* Lighting --------------------------------------------------- */}
        <ambientLight intensity={0.5} />
        <directionalLight position={[5, 5, 10]} intensity={0.8} />
        <directionalLight position={[-5, -3, -8]} intensity={0.3} />

        {/* Board ------------------------------------------------------ */}
        <BoardShell
          onTilePointerDown={onTilePointerDown}
          onTilePointerUp={onTilePointerUp}
        />
        <Pieces3D />
        <Highlights3D />

        {/* Camera ----------------------------------------------------- */}
        <CameraRig controlsRef={controlsRef} boardExtent={boardExtent} />
      </Canvas>

      <CameraOverlay zoomBy={zoomBy} orbitBy={orbitBy} resetView={resetView} />
    </>
  );
}
