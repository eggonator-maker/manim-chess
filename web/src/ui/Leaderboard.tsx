/**
 * Seat inputs + logged-game history.
 *
 * Sits between PresetLibrary and MoveLog in the sidebar.  Reuses
 * `.preset-lib` for the section frame (header + bottom border) and
 * `.preset-row`/`.preset-del` for game rows — zero new CSS.
 *
 * Seat inputs commit on BLUR, not on every keystroke.  Each commit
 * writes through to localStorage, and writing on every character of
 * "A-l-i-c-e" is five disk flushes and five React renders for
 * something nobody's reading until you tab out.  Local state is the
 * working buffer; the zustand store only sees finished names.  Same
 * split the EditorPalette save-name input uses for the same reason.
 *
 * Game rows are formatted the way the plan's mockup reads:
 *   Alice def. Bob · mate · 34p · Flat 8×8
 *   Bob  —  Alice  · draw · 88p · Torus 8×8
 * Winner goes first on checkmate, white goes first on stalemate (no
 * winner to put in front, and white-first matches every other move
 * list in the app).  Names fall back to "white"/"black" when the
 * seats were empty at the time — otherwise the row reads
 * "def.  · mate" and you can't tell what just happened.
 */

import { useEffect, useState } from "react";
import { useGameStore } from "../store/gameStore";
import type { LoggedGame } from "../store/ledger";

function formatRow(g: LoggedGame): { title: string; sub: string } {
  const w = g.white || "white";
  const b = g.black || "black";
  const title =
    g.winner === "white" ? `${w} def. ${b}`
    : g.winner === "black" ? `${b} def. ${w}`
    : `${w} — ${b}`;
  const tag = g.result === "checkmate" ? "mate" : "draw";
  return { title, sub: `${tag} · ${g.plies}p · ${g.board}` };
}

export function Leaderboard() {
  const players = useGameStore((s) => s.players);
  const gameLog = useGameStore((s) => s.gameLog);
  const setPlayer = useGameStore((s) => s.setPlayer);
  const deleteLoggedGame = useGameStore((s) => s.deleteLoggedGame);

  // Local drafts for the seat inputs.  Initialised from the store so
  // a saved name is already in the box on first paint.
  const [white, setWhite] = useState(players.white);
  const [black, setBlack] = useState(players.black);

  // If the store's seats change underneath us (some future "swap
  // seats" button, or hydration resolving after first paint) sync
  // that INTO the drafts.  A desynced input here is invisible —
  // commit-on-blur would silently clobber the new store value with
  // whatever stale text was sitting in the box.
  useEffect(() => setWhite(players.white), [players.white]);
  useEffect(() => setBlack(players.black), [players.black]);

  const commitWhite = () => white !== players.white && setPlayer("white", white);
  const commitBlack = () => black !== players.black && setPlayer("black", black);

  return (
    <div className="preset-lib">
      <div className="movelog-header">Leaderboard</div>

      {/* --- seat inputs ------------------------------------------- */}
      {/* Borrow .ed-save for flex-row + styled input.  The dot span
          doesn't flex-grow (no flex prop), input does. */}
      <div className="ed-save">
        <span title="White seat">●</span>
        <input
          type="text"
          placeholder="White player…"
          value={white}
          onChange={(e) => setWhite(e.target.value)}
          onBlur={commitWhite}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </div>
      <div className="ed-save" style={{ marginTop: 4 }}>
        <span title="Black seat">○</span>
        <input
          type="text"
          placeholder="Black player…"
          value={black}
          onChange={(e) => setBlack(e.target.value)}
          onBlur={commitBlack}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </div>

      {/* --- game log ---------------------------------------------- */}
      {/* .preset-row is `1fr auto auto` — with two children the text
          fills track 1, delete sits in track 2, track 3 collapses to
          zero.  Close enough to not need a new class. */}
      <div style={{ marginTop: 8 }}>
        {gameLog.length === 0 && (
          <div className="movelog-empty">no games finished</div>
        )}
        {gameLog.map((g) => {
          const { title, sub } = formatRow(g);
          return (
            <div key={g.id} className="preset-row">
              <div className="preset-info">
                <div className="preset-name" title={`${title} — ${sub}`}>
                  {title}
                </div>
                <div className="preset-board">{sub}</div>
              </div>
              <button
                className="preset-btn preset-del"
                onClick={() => deleteLoggedGame(g.id)}
                title="Delete this result"
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
