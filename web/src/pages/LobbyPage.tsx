/**
 * Lobby — your games, new-game form, and the open-match table.
 *
 * Three panes:
 *   • New game     — solo/bot game, starts immediately.
 *   • Find opponent — post a match request to the lobby; another human
 *                    joins, WS event navigates you both to the game.
 *   • Open matches — everyone else's requests.  Click Join → game starts.
 *
 * WS: `useLobbySocket` listens for `match.*` events.  Created/removed
 * update the open-match list; accepted (if it's YOUR request) navigates
 * straight to the new game.  The HTTP endpoints are also idempotent so
 * a missed WS event just means you see the change on the next refetch.
 */

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as api from "../api/client";
import { useLobbySocket } from "../hooks/useLobbySocket";
import { useAuthStore } from "../store/authStore";
import { MAX_BOARD_SIZE, MIN_BOARD_SIZE } from "../presets";

/** The board-config bits shared by "new game" and "find opponent".
 *  Lifted to top-level state so both forms stay in sync — if alice
 *  sets up a torus 10×10, the "Find opponent" button should post that
 *  same config, not a separate form's defaults. */
interface BoardConfig {
  topology: "flat" | "cylinder" | "torus";
  n: number;
  m: number;
  rectangular: boolean;
  seat: "white" | "black";
  rulesetId: string;     // "" = standard
}

const DEFAULT_CFG: BoardConfig = {
  topology: "flat",
  n: 8,
  m: 8,
  rectangular: false,
  seat: "white",
  rulesetId: "",
};

export function LobbyPage() {
  const username = useAuthStore((s) => s.username);
  const userId = useAuthStore((s) => s.userId);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();

  const [games, setGames] = useState<api.GameSummary[]>([]);
  const [rulesets, setRulesets] = useState<api.RulesetSummary[]>([]);
  const [matches, setMatches] = useState<api.MatchRequestOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // --- shared board-config state --------------------------------------------
  const [cfg, setCfg] = useState<BoardConfig>(DEFAULT_CFG);
  const updateCfg = (patch: Partial<BoardConfig>) =>
    setCfg((c) => ({ ...c, ...patch }));

  // Selected ruleset summary (for size-lock lookup). null if standard.
  const selectedRuleset = cfg.rulesetId
    ? rulesets.find((r) => r.id === cfg.rulesetId) ?? null
    : null;
  // A ruleset with a saved starting layout pins the board size.
  const sizeLocked = selectedRuleset?.start_n != null;

  // When the user picks a layouted ruleset, snap n/m to its
  // dimensions AND flip rectangular on (layouted rulesets always
  // carry both n and m — they may happen to be equal, but we're
  // respecting the authored values, not the square/rect toggle).
  const onRulesetChange = (rulesetId: string) => {
    const rs = rulesetId ? rulesets.find((r) => r.id === rulesetId) : null;
    if (rs?.start_n != null && rs.start_m != null) {
      updateCfg({ rulesetId, n: rs.start_n, m: rs.start_m, rectangular: true });
    } else {
      updateCfg({ rulesetId });
    }
  };

  // --- new-game-only state (bot knobs) --------------------------------------
  const [vsBot, setVsBot] = useState(false);
  const [botStrategy, setBotStrategy] =
    useState<"random" | "weighted" | "greedy">("weighted");
  const [creating, setCreating] = useState(false);
  const [posting, setPosting] = useState(false);  // match-request in flight

  // --- data loads -----------------------------------------------------------
  const refetchMatches = useCallback(async () => {
    try {
      setMatches(await api.listMatchRequests());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [gs, rs, ms] = await Promise.all([
          api.listGames(), api.listRulesets(), api.listMatchRequests(),
        ]);
        if (cancelled) return;
        setGames(gs);
        setRulesets(rs);
        setMatches(ms);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // --- WS hook --------------------------------------------------------------
  useLobbySocket({
    onOpen: refetchMatches,   // catch anything missed while disconnected
    onEvent: (ev) => {
      if (ev.type === "match.created") {
        // Optimistic insert.  The broadcast payload's `yours` flag is
        // the CREATOR's perspective, not ours — recompute.
        const patched: api.MatchRequestOut = {
          ...ev.request,
          yours: ev.request.creator_id === userId,
        };
        setMatches((m) => [patched, ...m.filter((x) => x.id !== patched.id)]);
      } else if (ev.type === "match.removed") {
        setMatches((m) => m.filter((x) => x.id !== ev.request_id));
      } else if (ev.type === "match.accepted") {
        // Only the two participants get this.  We're one of them.
        // Navigate to the new game.
        navigate(`/game/${ev.game_id}`);
      }
    },
  });

  // --- actions --------------------------------------------------------------
  const onCreate = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const resp = await api.createGame({
        topology: cfg.topology,
        n: cfg.n,
        m: cfg.rectangular ? cfg.m : undefined,
        creator_plays: cfg.seat,
        play_vs_bot: vsBot,
        bot_strategy: vsBot ? botStrategy : undefined,
        ruleset_id: cfg.rulesetId || undefined,
      });
      navigate(`/game/${resp.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCreating(false);
    }
  };

  const onFindOpponent = async () => {
    setPosting(true);
    setError(null);
    try {
      await api.createMatchRequest({
        topology: cfg.topology,
        n: cfg.n,
        m: cfg.rectangular ? cfg.m : undefined,
        creator_plays: cfg.seat,
        ruleset_id: cfg.rulesetId || undefined,
      });
      // The WS broadcast will insert it into the list.  No need to
      // refetch here; but do it anyway as a fallback in case the WS
      // connection is down.
      void refetchMatches();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPosting(false);
    }
  };

  const onAcceptMatch = async (id: string) => {
    try {
      const resp = await api.acceptMatchRequest(id);
      navigate(`/game/${resp.game_id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // Probably someone else accepted first — refetch to see the
      // fresh list.
      void refetchMatches();
    }
  };

  const onCancelMatch = async (id: string) => {
    try {
      await api.cancelMatchRequest(id);
      setMatches((m) => m.filter((x) => x.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onDelete = async (id: string) => {
    try {
      await api.deleteGame(id);
      setGames(games.filter((g) => g.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="page-lobby">
      <header className="lobby-header">
        <h1>Geometry Chess</h1>
        <div className="lobby-user">
          <span>{username}</span>
          <Link to="/rulesets">Rulesets</Link>
          <Link to="/local">Local play</Link>
          <button onClick={() => { logout(); navigate("/login"); }}>
            Log out
          </button>
        </div>
      </header>

      {error && <div className="lobby-error">{error}</div>}

      <div className="lobby-grid">
        {/* -------- Game config -------- */}
        <section className="lobby-pane">
          <h2>New game</h2>
          <form className="lobby-form" onSubmit={onCreate}>
            <label>
              Topology
              <select
                value={cfg.topology}
                onChange={(e) =>
                  updateCfg({ topology: e.target.value as BoardConfig["topology"] })
                }
              >
                <option value="flat">Flat</option>
                <option value="cylinder">Cylinder (files wrap)</option>
                <option value="torus">Torus (both wrap)</option>
              </select>
            </label>

            <label>
              Board size
              <div className="form-row">
                <input
                  type="number"
                  min={MIN_BOARD_SIZE}
                  max={MAX_BOARD_SIZE}
                  value={cfg.n}
                  disabled={sizeLocked}
                  onChange={(e) =>
                    updateCfg({ n: e.target.valueAsNumber || MIN_BOARD_SIZE })
                  }
                />
                {cfg.rectangular && (
                  <>
                    <span>×</span>
                    <input
                      type="number"
                      min={MIN_BOARD_SIZE}
                      max={MAX_BOARD_SIZE}
                      value={cfg.m}
                      disabled={sizeLocked}
                      onChange={(e) =>
                        updateCfg({ m: e.target.valueAsNumber || MIN_BOARD_SIZE })
                      }
                    />
                  </>
                )}
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={cfg.rectangular}
                  disabled={sizeLocked}
                  onChange={(e) => updateCfg({ rectangular: e.target.checked })}
                />
                Rectangular (N × M)
              </label>
              {sizeLocked && (
                <div className="preview-note">Board size locked by ruleset</div>
              )}
            </label>

            <label>
              Ruleset
              <select
                value={cfg.rulesetId}
                onChange={(e) => onRulesetChange(e.target.value)}
              >
                <option value="">Standard pieces</option>
                {rulesets.map((rs) => (
                  <option key={rs.id} value={rs.id}>
                    {rs.name} ({rs.piece_count} pieces)
                    {rs.start_n != null && ` · ${rs.start_n}×${rs.start_m}`}
                  </option>
                ))}
              </select>
            </label>

            <label>
              You play
              <select
                value={cfg.seat}
                onChange={(e) =>
                  updateCfg({ seat: e.target.value as "white" | "black" })
                }
              >
                <option value="white">White</option>
                <option value="black">Black</option>
              </select>
            </label>

            <label className="check">
              <input
                type="checkbox"
                checked={vsBot}
                onChange={(e) => setVsBot(e.target.checked)}
              />
              Play vs. computer
            </label>

            {vsBot && (
              <label>
                Bot strategy
                <select
                  value={botStrategy}
                  onChange={(e) =>
                    setBotStrategy(e.target.value as typeof botStrategy)
                  }
                >
                  <option value="random">Random</option>
                  <option value="weighted">Weighted random (captures preferred)</option>
                  <option value="greedy">Greedy (best material gain)</option>
                </select>
              </label>
            )}

            {/* Two submit paths share the form's config. "Create" starts
                an immediate solo/bot game; "Find" posts the same config
                to the lobby for a human opponent to accept. */}
            <div className="lobby-form-actions">
              <button type="submit" disabled={creating}>
                {creating ? "Creating…" : "Create game"}
              </button>
              <button
                type="button"
                onClick={onFindOpponent}
                disabled={posting || vsBot}
                title={vsBot ? "Uncheck 'vs. computer' to find a human" : undefined}
              >
                {posting ? "Posting…" : "Find opponent"}
              </button>
            </div>
          </form>
        </section>

        {/* -------- Open matches -------- */}
        <section className="lobby-pane">
          <h2>Open matches</h2>
          {loading && <div className="lobby-empty">Loading…</div>}
          {!loading && matches.length === 0 && (
            <div className="lobby-empty">
              No one waiting. Post a match with <em>Find opponent</em>.
            </div>
          )}
          {matches.map((m) => (
            <div key={m.id} className="lobby-game-row">
              <div className="lobby-game-info">
                <div className="lobby-game-name">
                  {m.creator_name}
                  <span className="lobby-match-seat">
                    {" "}plays {m.creator_plays}
                  </span>
                </div>
                <div className="lobby-game-meta">
                  {m.topology} · {m.n}×{m.m ?? m.n}
                  {" · "}
                  {m.ruleset_name ?? "standard pieces"}
                </div>
              </div>
              {m.yours ? (
                <button
                  className="lobby-btn lobby-del"
                  onClick={() => onCancelMatch(m.id)}
                  title="Cancel your request"
                >
                  Cancel
                </button>
              ) : (
                <button
                  className="lobby-btn"
                  onClick={() => onAcceptMatch(m.id)}
                >
                  Join
                </button>
              )}
            </div>
          ))}
        </section>

        {/* -------- Games list -------- */}
        <section className="lobby-pane">
          <h2>Your games</h2>
          {loading && <div className="lobby-empty">Loading…</div>}
          {!loading && games.length === 0 && (
            <div className="lobby-empty">No games yet.</div>
          )}
          {games.map((g) => (
            <div key={g.id} className="lobby-game-row">
              <div className="lobby-game-info">
                <div className="lobby-game-name">{g.board_name}</div>
                <div className="lobby-game-meta">
                  {g.your_seat ?? "spectating"} · ply {g.ply}
                  {g.result && ` · ${g.result}`}
                </div>
              </div>
              <Link to={`/game/${g.id}`} className="lobby-btn">Open</Link>
              <button
                className="lobby-btn lobby-del"
                onClick={() => onDelete(g.id)}
                title="Delete game"
              >
                ✕
              </button>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
