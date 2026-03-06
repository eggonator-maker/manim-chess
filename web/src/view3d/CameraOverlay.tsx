/**
 * On-screen camera controls.  Sits as a DOM sibling of the <Canvas>,
 * not inside it — R3F children are scene objects, you can't put a
 * <button> in there without drei's <Html> (which drags the button
 * around with the scene, wrong for a viewport-pinned HUD).
 *
 * The root div has `pointer-events: none` so the transparent
 * three-quarters of it doesn't swallow tile clicks.  Only the button
 * panel opts back in with `pointer-events: auto`.  Pressing a button
 * therefore also stops the pointerdown from reaching the canvas →
 * OrbitControls never arms → you don't accidentally orbit while
 * clicking zoom.
 *
 * Layout is a compass: orbit arrows on the cardinal points, reset in
 * the middle, zoom +/− stacked to the right.  Pure CSS Grid.
 *
 * Why these callbacks come in as props instead of this component
 * calling useCameraRig itself: useCameraRig owns the tap-vs-drag
 * gesture state, which is wired to BoardShell's pointer events inside
 * the Canvas.  Two instances of the hook = two gesture trackers, one
 * of which never receives events.  Board3D owns the single instance
 * and hands both halves of its output where they belong.
 */

/** Step sizes tuned so a single click is a noticeable change but you
 *  can still fine-position.  Zoom is multiplicative — three clicks
 *  halves the distance (0.8³ ≈ 0.51), which feels about right. */
const ZOOM_IN = 0.8;
const ZOOM_OUT = 1 / ZOOM_IN;
const ORBIT_STEP = Math.PI / 12; // 15°

export interface CameraOverlayProps {
  zoomBy: (scale: number) => void;
  orbitBy: (dAzimuth: number, dPolar: number) => void;
  resetView: () => void;
}

export function CameraOverlay({ zoomBy, orbitBy, resetView }: CameraOverlayProps) {
  return (
    <div className="cam-overlay">
      <div className="cam-panel">
        <div className="cam-compass">
          <button
            className="cam-btn cam-up"
            onClick={() => orbitBy(0, -ORBIT_STEP)}
            title="Orbit up"
          >
            ▲
          </button>
          <button
            className="cam-btn cam-left"
            onClick={() => orbitBy(ORBIT_STEP, 0)}
            title="Orbit left"
          >
            ◀
          </button>
          <button
            className="cam-btn cam-home"
            onClick={resetView}
            title="Reset view"
          >
            ⌂
          </button>
          <button
            className="cam-btn cam-right"
            onClick={() => orbitBy(-ORBIT_STEP, 0)}
            title="Orbit right"
          >
            ▶
          </button>
          <button
            className="cam-btn cam-down"
            onClick={() => orbitBy(0, ORBIT_STEP)}
            title="Orbit down"
          >
            ▼
          </button>
        </div>
        <div className="cam-zoom">
          <button
            className="cam-btn"
            onClick={() => zoomBy(ZOOM_IN)}
            title="Zoom in"
          >
            +
          </button>
          <button
            className="cam-btn"
            onClick={() => zoomBy(ZOOM_OUT)}
            title="Zoom out"
          >
            −
          </button>
        </div>
      </div>
    </div>
  );
}
