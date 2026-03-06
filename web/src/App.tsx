/**
 * Root shell.
 *
 * Layout grid defined in app.css:
 *   topbar  topbar
 *   board   sidebar
 *
 * Keyboard shortcuts mirror manim-chess interactive.py:
 *   u      undo last move
 *   Esc    deselect
 *
 * The two board views live under the same .board-area container;
 * only one is mounted at a time (no "hidden but live" — R3F's
 * requestAnimationFrame loop keeps running even for display:none
 * canvases, so we unmount to actually stop the draw loop).
 */

import { useEffect } from "react";
import { useGameStore } from "./store/gameStore";
import { EditorPalette } from "./ui/EditorPalette";
import { HUD } from "./ui/HUD";
import { ImportExport } from "./ui/ImportExport";
import { Leaderboard } from "./ui/Leaderboard";
import { MoveLog } from "./ui/MoveLog";
import { PresetLibrary } from "./ui/PresetLibrary";
import { ViewToggle } from "./ui/ViewToggle";
import { Board2D } from "./view2d/Board2D";
import { Board3D } from "./view3d/Board3D";

export function App() {
  const viewMode = useGameStore((s) => s.viewMode);
  const undo = useGameStore((s) => s.undo);
  const deselect = useGameStore((s) => s.deselect);

  // Global keyboard shortcuts.  Listen on window rather than the
  // grid element so they work regardless of focus (the R3F canvas
  // steals focus on click and is not naturally a keyboard target).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Don't eat keystrokes aimed at real inputs (preset <select>,
      // future in-page chat, etc.).
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

      if (e.key === "u" || e.key === "U") {
        e.preventDefault();
        undo();
      } else if (e.key === "Escape") {
        e.preventDefault();
        deselect();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, deselect]);

  return (
    <div className="app">
      <div className="topbar">
        <HUD />
        <ViewToggle />
        <ImportExport />
      </div>

      <div className="board-area">
        {viewMode === "3d" ? (
          <Board3D />
        ) : (
          <div className="board2d-wrap">
            <Board2D />
          </div>
        )}
        {/* Palette mounts last → highest in the paint order under
            `.board-area > * { inset: 0 }`.  Its root is pointer-
            events:none so the camera overlay's buttons (one layer
            down, bottom-right) remain clickable straight through it. */}
        <EditorPalette />
      </div>

      <div className="sidebar">
        <PresetLibrary />
        <Leaderboard />
        <MoveLog />
      </div>
    </div>
  );
}
