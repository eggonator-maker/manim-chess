/**
 * 2D SVG board.  Same palette, same store selectors, same
 * `clickSquare` dispatch as the 3D view — the two are drop-in
 * interchangeable.
 *
 * For periodic topologies we render **ghost tiles** one file/rank past
 * each wrapping edge, dimmed to 25% opacity.  This is the standard
 * cylinder-chess diagram convention: a rook on a1 threatening to wrap
 * to h1 is drawn as if h1 also exists to the *left* of a1.  Ghost
 * tiles are purely visual — clicking one dispatches to the real
 * (wrapped) square.
 *
 * This view is the React Native portability hedge.  react-native-svg
 * has the same <Svg>/<Rect>/<Text> API; porting this file is a rename.
 */

import { useMemo } from "react";
import { Color, sqKey, type Square } from "../engine/types";
import { useGameStore } from "../store/gameStore";
import { MARKER, theme } from "../styles/theme";

const TILE = 64; // px
const GHOST = 1; // how many ranks/files of ghost tiles past each periodic edge

export function Board2D() {
  const topology = useGameStore((s) => s.topology);
  const pieces = useGameStore((s) => s.gameState.pieces);
  const pieceDefs = useGameStore((s) => s.pieceDefs);
  const selected = useGameStore((s) => s.selected);
  const legalDests = useGameStore((s) => s.legalDests);
  const clickSquare = useGameStore((s) => s.clickSquare);

  const { nf, nr } = topology;
  const [wrapF, wrapR] = topology.periodic;

  // Visible range, including ghosts.  The real board occupies cells
  // [0, nf) × [0, nr); ghosts extend past each periodic axis by GHOST.
  const fLo = wrapF ? -GHOST : 0;
  const fHi = wrapF ? nf + GHOST : nf;
  const rLo = wrapR ? -GHOST : 0;
  const rHi = wrapR ? nr + GHOST : nr;

  const width = (fHi - fLo) * TILE;
  const height = (rHi - rLo) * TILE;

  /** Screen coordinates of cell (f, r) — rank 0 at the bottom. */
  const cellX = (f: number) => (f - fLo) * TILE;
  const cellY = (r: number) => (rHi - 1 - r) * TILE;

  /** Wrap a ghost cell to its real square.  Per-axis modulus — on a
   *  rectangular torus, using the file period to wrap a rank would
   *  dispatch clicks to the wrong row. */
  const wrap = (f: number, r: number): Square => [
    ((f % nf) + nf) % nf,
    ((r % nr) + nr) % nr,
  ];

  // Materialise the tile grid once per topology.
  const tiles = useMemo(() => {
    const out: Array<{ f: number; r: number; ghost: boolean; light: boolean }> =
      [];
    for (let r = rLo; r < rHi; r++) {
      for (let f = fLo; f < fHi; f++) {
        const real = wrap(f, r);
        const ghost = f < 0 || f >= nf || r < 0 || r >= nr;
        out.push({
          f,
          r,
          ghost,
          light: topology.squareColour(real) === 1,
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topology]);

  return (
    <div className="board2d-wrap">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{ background: theme.background, userSelect: "none" }}
      >
        {/* --- tiles ---------------------------------------------- */}
        {tiles.map(({ f, r, ghost, light }) => (
          <rect
            key={`t${f},${r}`}
            x={cellX(f)}
            y={cellY(r)}
            width={TILE}
            height={TILE}
            fill={light ? theme.lightTile : theme.darkTile}
            opacity={ghost ? theme.ghostTileOpacity : 1}
            stroke="#000"
            strokeWidth={0.5}
            onClick={() => void clickSquare(wrap(f, r))}
            style={{ cursor: "pointer" }}
          />
        ))}

        {/* --- selection ring ------------------------------------- */}
        {selected && (
          <circle
            cx={cellX(selected[0]) + TILE / 2}
            cy={cellY(selected[1]) + TILE / 2}
            r={MARKER.selectRadius * TILE}
            fill="none"
            stroke={theme.selection}
            strokeWidth={4}
            pointerEvents="none"
          />
        )}

        {/* --- legal-move markers --------------------------------- */}
        {[...legalDests.entries()].map(([key, cand]) => {
          const [f, r] = key.split(",").map(Number) as [number, number];
          const cx = cellX(f) + TILE / 2;
          const cy = cellY(r) + TILE / 2;
          return cand.capture ? (
            <circle
              key={`m${key}`}
              cx={cx}
              cy={cy}
              r={MARKER.captureRadius * TILE}
              fill="none"
              stroke={theme.captureMove}
              strokeWidth={4}
              pointerEvents="none"
            />
          ) : (
            <circle
              key={`m${key}`}
              cx={cx}
              cy={cy}
              r={MARKER.quietRadius * TILE}
              fill={theme.quietMove}
              opacity={0.85}
              pointerEvents="none"
            />
          );
        })}

        {/* --- pieces --------------------------------------------- */}
        {[...pieces.entries()].map(([key, p]) => {
          const [f, r] = key.split(",").map(Number) as [number, number];
          const def = pieceDefs.get(p.typeId);
          const glyph = def
            ? p.color === Color.WHITE
              ? def.glyphs.white
              : def.glyphs.black
            : "?";
          const fill =
            p.color === Color.WHITE ? theme.whitePiece : theme.blackPiece;
          // The glyph itself is also a click target — otherwise
          // tapping a piece on mobile hits the text element and the
          // rect underneath never fires.
          return (
            <text
              key={`p${key}`}
              x={cellX(f) + TILE / 2}
              y={cellY(r) + TILE / 2}
              fontSize={TILE * 0.75}
              textAnchor="middle"
              dominantBaseline="central"
              fill={fill}
              stroke="#000"
              strokeWidth={0.5}
              onClick={() => void clickSquare([f, r])}
              style={{ cursor: "pointer" }}
            >
              {glyph}
            </text>
          );
        })}
      </svg>
    </div>
  );
}
