/**
 * Collapsible turn history.
 *
 * One entry per PlayedTurn — placements and passes both show, so the
 * log reads as the true sequence of events.  Auto-passes are visually
 * quieter (smaller, muted) because they're derived, not decisions.
 *
 * We render the shape name rather than the raw notation string; the
 * notation is the title= tooltip for debugging/export parity.
 * `@col,row` coordinates are 0-based (matching the engine) — if that
 * turns out to confuse players we can +1 in the display later.
 *
 * No click-to-highlight yet.  That needs a transient "flash these
 * cells" channel on the store that Board listens to — deferred to a
 * later pass to keep this file dumb.
 */

import { useEffect, useRef } from "react";
import { useGameStore } from "../store/gameStore";
import { theme } from "../styles/theme";

export function MoveLog() {
  const moveLog = useGameStore((s) => s.moveLog);
  const shapes = useGameStore((s) => s.shapes);
  const seating = useGameStore((s) => s.seating);
  const showMoveLog = useGameStore((s) => s.showMoveLog);
  const toggleMoveLog = useGameStore((s) => s.toggleMoveLog);

  // Auto-scroll to bottom when new entries land and the log is open.
  // ref-on-a-sentinel pattern — simpler than measuring scrollHeight.
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (showMoveLog) endRef.current?.scrollIntoView({ block: "end" });
  }, [moveLog.length, showMoveLog]);

  const colorName = (idx: number) =>
    seating.colors.find((c) => c.index === idx)?.name ?? `C${idx}`;
  const colorHex = (idx: number) =>
    seating.colors.find((c) => c.index === idx)?.hex ?? theme.cellUnknown;

  return (
    <aside className="move-log">
      <button
        type="button"
        className="move-log-toggle"
        onClick={toggleMoveLog}
        aria-expanded={showMoveLog}
      >
        Moves ({moveLog.length}) {showMoveLog ? "▾" : "▸"}
      </button>

      {showMoveLog && (
        <ol className="move-log-list">
          {moveLog.length === 0 && (
            <li className="move-log-empty">No moves yet</li>
          )}
          {moveLog.map((turn, i) => {
            if (turn.kind === "pass") {
              return (
                <li key={i} className="move-log-pass" title={turn.notation}>
                  <span
                    className="move-log-dot"
                    style={{ background: colorHex(turn.colorIndex) }}
                  />
                  <span style={{ color: theme.textMuted }}>
                    {colorName(turn.colorIndex)} passed
                  </span>
                </li>
              );
            }
            const shapeName = shapes.get(turn.pieceId)?.name ?? turn.pieceId;
            return (
              <li key={i} className="move-log-place" title={turn.notation}>
                <span
                  className="move-log-dot"
                  style={{ background: colorHex(turn.colorIndex) }}
                />
                <span>
                  {colorName(turn.colorIndex)} · {shapeName}
                </span>
                <span className="move-log-coord">
                  @{turn.anchor[0]},{turn.anchor[1]}
                </span>
              </li>
            );
          })}
          <div ref={endRef} />
        </ol>
      )}
    </aside>
  );
}
