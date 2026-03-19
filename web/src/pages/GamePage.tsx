/**
 * Server-backed game view.  Same board-area + sidebar layout as local
 * play, but the store is connected to a server game ID and polls for
 * opponent moves.
 *
 * Keyboard shortcuts from interactive.py carry over (Esc = deselect).
 * Undo is disabled — server move log is append-only.
 *
 * Polling: simple interval.  A WebSocket would be nicer but the store
 * is already built around pull-to-refresh (`pollServerGame` skips the
 * expensive rehydrate when ply hasn't changed), so this is fine for
 * now and one less thing to wire through the dev proxy.
 */

import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { useGameStore } from "../store/gameStore";
import { HUD } from "../ui/HUD";
import { MoveLog } from "../ui/MoveLog";
import { ViewToggle } from "../ui/ViewToggle";
import { Board2D } from "../view2d/Board2D";
import { Board3D } from "../view3d/Board3D";

const POLL_INTERVAL_MS = 3000;

export function GamePage() {
  const { gameId } = useParams<{ gameId: string }>();

  const connect = useGameStore((s) => s.connectToServerGame);
  const poll = useGameStore((s) => s.pollServerGame);
  const disconnect = useGameStore((s) => s.disconnectServerGame);
  const viewMode = useGameStore((s) => s.viewMode);
  const deselect = useGameStore((s) => s.deselect);
  const seats = useGameStore((s) => s.seats);
  const gameOver = useGameStore((s) => s.gameOver);
  const isSyncing = useGameStore((s) => s.isSyncing);
  const connected = useGameStore((s) => s.gameId) === gameId;

  // --- connect on mount, disconnect on unmount ------------------------------
  useEffect(() => {
    if (!gameId) return;
    connect(gameId).catch((e) => {
      // 404/403 — let the user know, leave the store in its prior
      // state.  A proper error boundary would render a message here;
      // for now we log and the page shows the stale board.
      console.error("failed to connect to game:", e);
    });
    return () => { disconnect(); };
  }, [gameId, connect, disconnect]);

  // --- poll for opponent moves ---------------------------------------------
  useEffect(() => {
    if (!gameId || gameOver) return; // no point polling a finished game
    const h = setInterval(() => { void poll(); }, POLL_INTERVAL_MS);
    return () => clearInterval(h);
  }, [gameId, gameOver, poll]);

  // --- keyboard shortcuts ---------------------------------------------------
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        e.preventDefault();
        deselect();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deselect]);

  return (
    <div className="app">
      <div className="topbar">
        <HUD />
        <ViewToggle />
        <div className="toolbar">
          {seats?.yourSeat && (
            <span className="seat-badge">
              You: {seats.yourSeat}
            </span>
          )}
          {isSyncing && <span className="sync-dot" title="Syncing…">⟳</span>}
          <Link to="/" className="lobby-btn">← Lobby</Link>
        </div>
      </div>

      <div className="board-area">
        {!connected ? (
          <div className="page-center"><div>Loading…</div></div>
        ) : viewMode === "3d" ? (
          <Board3D />
        ) : (
          <div className="board2d-wrap">
            <Board2D />
          </div>
        )}
      </div>

      <div className="sidebar">
        <MoveLog />
      </div>
    </div>
  );
}
