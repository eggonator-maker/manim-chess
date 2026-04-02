/**
 * Browse and launch variants.  Presets up top, localStorage customs
 * below.  Cards are dumb — they build the record on click and hand
 * it to the store's loadGameRecord, then navigate to /.
 *
 * We instantiate each preset factory once at render so cards can read
 * board size / colour count off the record for their summary line.
 * That's five cheap object-literal builds per render — no need to
 * memoize.
 */

import { Link, useNavigate } from "react-router-dom";
import { VARIANTS } from "../presets";
import type { GameRecord } from "../schemas";
import { useGameStore } from "../store/gameStore";

function VariantCard(props: {
  title: string;
  record: GameRecord;
  onPlay: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const { record } = props;
  const colors = record.seating.colors;
  return (
    <div className="variant-card">
      <div className="variant-card-head">
        <strong>{props.title}</strong>
        <div className="variant-swatches">
          {colors.map((c) => (
            <span
              key={c.index}
              className="variant-swatch"
              style={{ background: c.hex }}
              title={c.name}
            />
          ))}
        </div>
      </div>
      <div className="variant-card-meta">
        {record.board.width}×{record.board.height}
        {" · "}
        {colors.length} colour{colors.length !== 1 ? "s" : ""}
        {" · "}
        {record.seating.playerCount} player{record.seating.playerCount !== 1 ? "s" : ""}
        {" · "}
        {record.pieces.length} pieces
      </div>
      <div className="variant-card-actions">
        <button type="button" onClick={props.onPlay}>Play</button>
        {props.onEdit !== undefined && (
          <button type="button" onClick={props.onEdit}>Edit</button>
        )}
        {props.onDelete !== undefined && (
          <button type="button" onClick={props.onDelete}>Delete</button>
        )}
      </div>
    </div>
  );
}

export function VariantListPage() {
  const navigate = useNavigate();
  const loadGameRecord = useGameStore((s) => s.loadGameRecord);
  const customVariants = useGameStore((s) => s.customVariants);
  const deleteCustomVariant = useGameStore((s) => s.deleteCustomVariant);

  function play(record: GameRecord) {
    loadGameRecord(record);
    navigate("/");
  }

  return (
    <div className="variant-list-page">
      <header className="page-header">
        <h1>Variants</h1>
        <div>
          <Link to="/editor" className="hud-link">+ New variant</Link>
          {" · "}
          <Link to="/" className="hud-link">Back to game</Link>
        </div>
      </header>

      <section>
        <h2>Presets</h2>
        <div className="variant-grid">
          {Object.entries(VARIANTS).map(([key, entry]) => {
            const record = entry.build();
            return (
              <VariantCard
                key={key}
                title={entry.label}
                record={record}
                onPlay={() => play(record)}
              />
            );
          })}
        </div>
      </section>

      <section>
        <h2>Custom</h2>
        {customVariants.length === 0 ? (
          <p className="variant-empty">
            Nothing saved yet.{" "}
            <Link to="/editor">Build one</Link>.
          </p>
        ) : (
          <div className="variant-grid">
            {customVariants.map((cv) => (
              <VariantCard
                key={cv.id}
                title={cv.name}
                record={cv.record}
                onPlay={() => play(cv.record)}
                onEdit={() => navigate(`/editor/${cv.id}`)}
                onDelete={() => {
                  if (confirm(`Delete "${cv.name}"?`)) deleteCustomVariant(cv.id);
                }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
