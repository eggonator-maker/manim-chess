/**
 * Saved rulesets — list + create-new button.
 */

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as api from "../api/client";

export function RulesetListPage() {
  const navigate = useNavigate();
  const [rulesets, setRulesets] = useState<api.RulesetSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.listRulesets()
      .then((rs) => { if (!cancelled) setRulesets(rs); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const onDelete = async (id: string) => {
    try {
      await api.deleteRuleset(id);
      setRulesets(rulesets.filter((r) => r.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="page-lobby">
      <header className="lobby-header">
        <h1>Rulesets</h1>
        <div className="lobby-user">
          <Link to="/">← Lobby</Link>
          <button onClick={() => navigate("/rulesets/new")}>
            + New ruleset
          </button>
        </div>
      </header>

      {error && <div className="lobby-error">{error}</div>}

      <section className="lobby-pane">
        {loading && <div className="lobby-empty">Loading…</div>}
        {!loading && rulesets.length === 0 && (
          <div className="lobby-empty">
            No custom rulesets yet. Create one to define your own pieces.
          </div>
        )}
        {rulesets.map((rs) => (
          <div key={rs.id} className="lobby-game-row">
            <div className="lobby-game-info">
              <div className="lobby-game-name">{rs.name}</div>
              <div className="lobby-game-meta">
                {rs.piece_count} piece{rs.piece_count === 1 ? "" : "s"}
              </div>
            </div>
            <Link to={`/rulesets/${rs.id}`} className="lobby-btn">Edit</Link>
            <button
              className="lobby-btn lobby-del"
              onClick={() => onDelete(rs.id)}
              title="Delete ruleset"
            >
              ✕
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
