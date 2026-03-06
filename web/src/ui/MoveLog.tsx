/**
 * Scrollable move history, two columns (white / black).  UCI notation
 * for now — SAN needs a full position replay to generate, which is
 * v2.
 */

import { useGameStore } from "../store/gameStore";

export function MoveLog() {
  const moveLog = useGameStore((s) => s.moveLog);

  // Group into (whiteMove, blackMove) pairs.
  const rows: Array<[string, string | undefined]> = [];
  for (let i = 0; i < moveLog.length; i += 2) {
    rows.push([moveLog[i]!.uci, moveLog[i + 1]?.uci]);
  }

  return (
    <div className="movelog">
      <div className="movelog-header">Moves</div>
      <div className="movelog-body">
        {rows.length === 0 && <div className="movelog-empty">—</div>}
        {rows.map(([w, b], i) => (
          <div key={i} className="movelog-row">
            <span className="movelog-num">{i + 1}.</span>
            <span className="movelog-white">{w}</span>
            <span className="movelog-black">{b ?? ""}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
