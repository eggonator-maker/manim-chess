/**
 * Main game screen.  Pure layout glue — every child component reads
 * the store on its own, so this file has no store subscriptions and
 * no state.  Mirrors chess LocalPlayPage in role and simplicity.
 *
 * Grid:
 *
 *   ┌─────────────────────────── HUD ───────────────────────────┐
 *   │                                                           │
 *   │   ┌───────────────────────────┐   ┌───────────────────┐   │
 *   │   │                           │   │   ScorePanel      │   │
 *   │   │         Board             │   │                   │   │
 *   │   │                           │   │   MoveLog         │   │
 *   │   │                           │   │                   │   │
 *   │   └───────────────────────────┘   └───────────────────┘   │
 *   │                                                           │
 *   │   OrientationControls (only when a piece is selected)     │
 *   │                                                           │
 *   │   ┌───────────────────── Tray ────────────────────────┐   │
 *   │   └───────────────────────────────────────────────────┘   │
 *   │                                                           │
 *   └───────────────────────────────────────────────────────────┘
 *
 * OrientationControls is rendered unconditionally — it hides ITSELF
 * when nothing's selected.  Rendering it here unconditionally keeps
 * its keyboard listener alive so Ctrl+Z works at all times.
 */

import { HUD } from "../ui/HUD";
import { MoveLog } from "../ui/MoveLog";
import { OrientationControls } from "../ui/OrientationControls";
import { ScorePanel } from "../ui/ScorePanel";
import { Board } from "../view/Board";
import { Tray } from "../view/Tray";

export function PlayPage() {
  return (
    <div className="play-page">
      <HUD />
      <div className="play-main">
        <div className="play-center">
          <Board />
          <OrientationControls />
          <Tray />
        </div>
        <div className="play-side">
          <ScorePanel />
          <MoveLog />
        </div>
      </div>
    </div>
  );
}
