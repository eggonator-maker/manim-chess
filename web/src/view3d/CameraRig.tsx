/**
 * Camera controls + tap-vs-drag gesture disambiguation.
 *
 * The problem
 * -----------
 * OrbitControls captures ALL pointer events on the canvas.  A plain
 * click-to-select would fight with click-to-orbit.  manim's solution
 * was "hold `d` to orbit, plain click = select" — fine on desktop,
 * undiscoverable, and there's no `d` key on a phone.
 *
 * The solution
 * ------------
 * We let OrbitControls run unconditionally.  A small amount of camera
 * drift during a tap is imperceptible (especially with damping off),
 * and we can undo it.  The decision tree:
 *
 *   pointerdown on a tile
 *     → remember screen pos, timestamp, and which square was hit
 *     → snapshot the camera's state (via controls.saveState)
 *     → DO NOT stop propagation — OrbitControls also receives this
 *       event and arms itself
 *
 *   pointermove (globally, on window)
 *     → if cumulative drag > TAP_SLOP px → mark as drag, forget the
 *       square (OrbitControls is already orbiting; let it)
 *
 *   pointerup on a tile
 *     → if a square is still remembered (i.e. we never exceeded
 *       TAP_SLOP) AND it's the same square AND dt < TAP_MAXTIME
 *       → it was a tap: dispatch store.clickSquare(sq) AND reset the
 *         camera (controls.reset) to undo the tiny drift
 *     → else it was a drag: the orbit already happened; do nothing
 *
 *   pointerup NOT on a tile (canvas background)
 *     → if a square is remembered and we haven't dragged → this is a
 *       "slipped off the tile" tap; treat as deselect
 *
 * Touch-specific
 * --------------
 * Two-finger gestures (pinch-zoom, two-finger pan) are handled
 * entirely by OrbitControls and never hit a tile (R3F only raycasts
 * the primary pointer).  One-finger behaves exactly as described
 * above — tap selects, drag orbits.
 *
 * Thresholds
 * ----------
 * TAP_SLOP = 6 px and TAP_MAXTIME = 300 ms are tuned for a slightly
 * shaky finger.  Desktop mice rarely move >2px during a click so
 * these are generous.
 */

import { useCallback, useEffect, useRef } from "react";
import { Vector3 } from "three";
import { OrbitControls } from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { ThreeEvent } from "@react-three/fiber";
import { sqEq, type Square } from "../engine/types";
import { useGameStore } from "../store/gameStore";

const TAP_SLOP = 6; // px
const TAP_MAXTIME = 300; // ms

// Scratch vectors for the overlay drive callbacks — reused across
// calls rather than allocating on every button press.  Not for
// correctness (the GC would handle it fine) but so a held-down orbit
// button in a future hold-to-repeat mode isn't an allocation loop.
const _offset = new Vector3();
const _right = new Vector3();

/**
 * Ref-held state for one gesture.  We use a ref (not useState) because
 * pointer handlers fire many times per frame during a drag and we
 * don't want to re-render on every pointermove.
 */
interface GestureState {
  square: Square | null;
  startX: number;
  startY: number;
  startT: number;
  isDrag: boolean;
}

const idleGesture = (): GestureState => ({
  square: null,
  startX: 0,
  startY: 0,
  startT: 0,
  isDrag: false,
});

/**
 * `homePos` — the camera position to snap to when the user hits the
 * "home" overlay button.  We CAN'T use `controls.reset()` for this:
 * the tap-vs-drag machinery below calls `saveState()` on every
 * pointerdown, which overwrites OrbitControls' single save slot with
 * whatever the camera happened to be at the moment your finger hit
 * the board.  Calling `reset()` from the overlay would snap you back
 * to your last tap, not to the default view.
 *
 * So we keep our own home snapshot outside OrbitControls.  The target
 * is always origin (all three topologies centre on [0,0,0]), only the
 * position varies per topology/size.
 */
export function useCameraRig(homePos: readonly [number, number, number]) {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const gesture = useRef<GestureState>(idleGesture());

  // Ref-held so the callbacks below don't close over a stale value
  // when the topology changes.  Updated synchronously on every render;
  // the callbacks read .current at call time.
  const homeRef = useRef(homePos);
  homeRef.current = homePos;

  const clickSquare = useGameStore((s) => s.clickSquare);
  const deselect = useGameStore((s) => s.deselect);

  // -----------------------------------------------------------------
  //  Global pointermove listener — must be on window, not the canvas,
  //  because a fast drag can leave the canvas before R3F fires a
  //  pointer event on any mesh.
  // -----------------------------------------------------------------

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const g = gesture.current;
      if (g.square === null || g.isDrag) return;
      const dx = e.clientX - g.startX;
      const dy = e.clientY - g.startY;
      if (dx * dx + dy * dy > TAP_SLOP * TAP_SLOP) {
        // Crossed the slop threshold → this is a drag, not a tap.
        // OrbitControls is already orbiting (it received the same
        // pointerdown we did).  We just stop tracking the square so
        // pointerup becomes a no-op.
        g.isDrag = true;
        g.square = null;
      }
    };

    // A pointerup anywhere (not on a tile) while a gesture is armed
    // means the user tapped a tile and then slid off it before
    // releasing.  Treat as cancel/deselect — mirrors manim's
    // "click an empty square" behaviour.
    const onUp = () => {
      const g = gesture.current;
      if (g.square !== null && !g.isDrag) {
        // Tile pointerup fires first (it stopPropagation's), so if we
        // get here with a square still armed, the up was off-tile.
        controlsRef.current?.reset();
        deselect();
      }
      gesture.current = idleGesture();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [deselect]);

  // -----------------------------------------------------------------
  //  Tile event handlers — passed to BoardShell
  // -----------------------------------------------------------------

  const onTilePointerDown = useCallback(
    (sq: Square, e: ThreeEvent<PointerEvent>) => {
      // R3F gives us the *native* PointerEvent on e.nativeEvent.
      const ne = e.nativeEvent;
      gesture.current = {
        square: sq,
        startX: ne.clientX,
        startY: ne.clientY,
        startT: performance.now(),
        isDrag: false,
      };
      // Snapshot the camera so we can undo drift on tap-release.
      // saveState() is a cheap copy of position + target + zoom.
      controlsRef.current?.saveState();
      // IMPORTANT: we do NOT call e.nativeEvent.stopPropagation() —
      // OrbitControls listens on the canvas DOM element and needs to
      // see this pointerdown to arm itself.  (e.stopPropagation() —
      // the R3F one — was already called in BoardShell to suppress
      // back-of-cylinder hits; that only affects R3F's internal
      // raycast fanout, not DOM propagation.)
    },
    [],
  );

  const onTilePointerUp = useCallback(
    (sq: Square, _e: ThreeEvent<PointerEvent>) => {
      const g = gesture.current;
      gesture.current = idleGesture();

      if (g.square === null || g.isDrag) return;

      const dt = performance.now() - g.startT;
      if (dt > TAP_MAXTIME) return; // long-press — treat as abort

      // Must release on the same square we pressed.  A tap that
      // slides from e4 to e5 without exceeding TAP_SLOP is
      // *technically* a tap, but the user's intent is ambiguous —
      // safest to abort.
      if (!sqEq(sq, g.square)) return;

      // It was a tap!  Undo the camera drift and dispatch.
      controlsRef.current?.reset();
      void clickSquare(sq);
    },
    [clickSquare],
  );

  // -----------------------------------------------------------------
  //  Overlay drive callbacks — what the on-screen buttons call.
  //
  //  All three mutate `controls.object.position` / `controls.target`
  //  directly and then call `controls.update()`.  `update()` reads
  //  position-minus-target into spherical coords, applies the
  //  min/max clamps (distance + polar angle), and writes back — so
  //  these get clamped for free without us knowing the limits here.
  //
  //  We DON'T use OrbitControls' internal `dollyIn`/`rotateLeft`
  //  helpers.  They work by adding to an internal `sphericalDelta`
  //  accumulator that `update()` drains — fine, but the next user
  //  drag would also add to the same accumulator and the button-press
  //  delta would get tangled up with it.  Direct position mutation
  //  has no accumulator, no entanglement.
  // -----------------------------------------------------------------

  /** scale > 1 → farther (zoom out), < 1 → closer (zoom in). */
  const zoomBy = useCallback((scale: number) => {
    const c = controlsRef.current;
    if (!c) return;
    _offset.subVectors(c.object.position, c.target).multiplyScalar(scale);
    c.object.position.copy(c.target).add(_offset);
    c.update();
  }, []);

  /** dAzimuth rotates around the up axis (spin left/right).
   *  dPolar tilts toward/away from the up axis (raise/lower). */
  const orbitBy = useCallback((dAzimuth: number, dPolar: number) => {
    const c = controlsRef.current;
    if (!c) return;
    _offset.subVectors(c.object.position, c.target);
    // Azimuth: rotate around camera `up`.  Our up is [0,0,1] (set in
    // Board3D) so this spins around the z axis — same as grabbing the
    // board edge and twisting.
    if (dAzimuth !== 0) {
      _offset.applyAxisAngle(c.object.up, dAzimuth);
    }
    // Polar: rotate around the "right" vector (up × offset).  Naturally
    // stops at the poles because update()'s polar clamp is [0, π].
    if (dPolar !== 0) {
      _right.crossVectors(c.object.up, _offset).normalize();
      _offset.applyAxisAngle(_right, dPolar);
    }
    c.object.position.copy(c.target).add(_offset);
    c.update();
  }, []);

  const resetView = useCallback(() => {
    const c = controlsRef.current;
    if (!c) return;
    const [hx, hy, hz] = homeRef.current;
    c.object.position.set(hx, hy, hz);
    c.target.set(0, 0, 0);
    c.update();
  }, []);

  return {
    controlsRef,
    onTilePointerDown,
    onTilePointerUp,
    zoomBy,
    orbitBy,
    resetView,
  };
}

/**
 * The actual OrbitControls element.  Damping is OFF — with damping on,
 * the `reset()` call after a tap produces a visible snap-back.  v1.1
 * can restore damping + a smarter reset (animate back over 100ms).
 *
 * `boardExtent` = max(nf, nr).  Distance clamps scale with it so a
 * 4×4 board and a 16×16 board both let you zoom to roughly the same
 * "tile fills the screen" / "whole board visible" extremes.  Without
 * these clamps, hammering the zoom-in overlay button would fly the
 * camera through the board and out the other side.
 */
export function CameraRig({
  controlsRef,
  boardExtent,
}: {
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
  boardExtent: number;
}) {
  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping={false}
      minDistance={boardExtent * 0.4}
      maxDistance={boardExtent * 5}
      // Keep pan on right-mouse / two-finger only — left-drag is
      // reserved for rotate (which the tap disambiguator coexists
      // with).  This is the OrbitControls default but we set it
      // explicitly for documentation value.
      mouseButtons={{
        LEFT: 0, // ROTATE
        MIDDLE: 1, // DOLLY
        RIGHT: 2, // PAN
      }}
      touches={{
        ONE: 0, // ROTATE
        TWO: 2, // DOLLY_PAN
      }}
      // Don't let the user orbit under the board — looking at a
      // flat board from below is disorienting.  Cylinder/torus are
      // fine from any angle, so this is a compromise for the flat
      // default preset.  v1.1: set per-topology.
      minPolarAngle={0}
      maxPolarAngle={Math.PI}
    />
  );
}
