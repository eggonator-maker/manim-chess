/**
 * Live score readout, one row per colour.
 *
 * Scores are negative until you empty your hand (−89 fresh, climbing
 * toward 0), so the "highest" score is the one closest to zero.  We
 * render the sign explicitly so "−12" reads as "12 cells unplaced"
 * rather than "12 points".
 *
 * The winners() helper from scoring handles ties — multiple colours
 * can share the crown.  Winners are only crowned when the game is
 * actually over; mid-game the leading score just sits on top by sort
 * order, no crown.
 *
 * Colours that have passed get a small "out" badge so a hotseat
 * player scanning the panel knows who's still in play without
 * watching the turn chip.
 */

import { useMemo } from "react";
import { winners } from "../engine/scoring";
import { useGameStore } from "../store/gameStore";
import { theme } from "../styles/theme";

export function ScorePanel() {
  const seating = useGameStore((s) => s.seating);
  const scores = useGameStore((s) => s.scores);
  const passed = useGameStore((s) => s.gameState.passed);
  const hands = useGameStore((s) => s.gameState.hands);
  const gameOver = useGameStore((s) => s.gameOver);

  // Sort rows best-to-worst so the leader is always on top.  Stable
  // against turn order so the rows don't shuffle every placement.
  const rows = useMemo(() => {
    return seating.colors
      .map((c) => ({
        def: c,
        score: scores.get(c.index) ?? 0,
        remaining: hands.get(c.index)?.size ?? 0,
        out: passed.has(c.index),
      }))
      .sort((a, b) => b.score - a.score || a.def.index - b.def.index);
  }, [seating, scores, hands, passed]);

  const winnerSet = useMemo(
    () => (gameOver ? new Set(winners(scores)) : new Set<number>()),
    [gameOver, scores],
  );

  return (
    <aside className="score-panel">
      <h3>Scores</h3>
      {rows.map((r) => {
        const won = winnerSet.has(r.def.index);
        return (
          <div
            key={r.def.index}
            className={`score-row${won ? " score-row-winner" : ""}${
              r.out && !won ? " score-row-out" : ""
            }`}
          >
            <span
              className="score-swatch"
              style={{ background: r.def.hex }}
              title={r.def.name}
            />
            <span className="score-name">
              {r.def.name}
              {won && <span className="score-crown" title="Winner"> ♛</span>}
              {r.out && !gameOver && (
                <span className="score-badge">out</span>
              )}
            </span>
            <span className="score-value">
              {/* Explicit sign on nonzero — "−12" not "-12" (proper
                  minus glyph), "+15" for a bonus finish, "0" bare. */}
              {r.score > 0 ? `+${r.score}` : r.score < 0 ? `−${-r.score}` : "0"}
            </span>
            <span className="score-sub" style={{ color: theme.textMuted }}>
              {r.remaining} left
            </span>
          </div>
        );
      })}
    </aside>
  );
}
