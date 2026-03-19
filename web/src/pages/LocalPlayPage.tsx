/**
 * Local-only play shell — the old root `App` before routing landed.
 *
 * Position editor, custom presets, undo, import/export all work here
 * because none of it touches the server.  Kept as a separate route
 * (`/local`) so you can still scratch out positions offline.
 */

import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useGameStore } from "../store/gameStore";
import { EditorPalette } from "../ui/EditorPalette";
import { HUD } from "../ui/HUD";
import { ImportExport } from "../ui/ImportExport";
import { Leaderboard } from "../ui/Leaderboard";
import { MoveLog } from "../ui/MoveLog";
import { PresetLibrary } from "../ui/PresetLibrary";
import { ViewToggle } from "../ui/ViewToggle";
import { Board2D } from "../view2d/Board2D";
import { Board3D } from "../view3d/Board3D";

export function LocalPlayPage() {
  const viewMode = useGameStore((s) => s.viewMode);
  const undo = useGameStore((s) => s.undo);
  const deselect = useGameStore((s) => s.deselect);
  const gameId = useGameStore((s) => s.gameId);
  const disconnect = useGameStore((s) => s.disconnectServerGame);

  // If we arrived here with a server game still connected (user hit
  // Back from GamePage without our unmount firing, or typed /local
  // directly), clear it now.  The editor and undo assume local mode.
  useEffect(() => {
    if (gameId !== null) disconnect();
  }, [gameId, disconnect]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
        <Link to="/" className="lobby-btn">← Lobby</Link>
      </div>

      <div className="board-area">
        {viewMode === "3d" ? (
          <Board3D />
        ) : (
          <div className="board2d-wrap">
            <Board2D />
          </div>
        )}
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
