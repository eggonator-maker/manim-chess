/**
 * Piece glyphs.  Port of board.py:_make_piece_mob.
 *
 * manim renders unicode chess glyphs as stroke-only Text mobjects,
 * depth-tested so the shell occludes pieces on the far side.  We use
 * drei's <Text> (troika-three-text under the hood) with outlineWidth
 * for the stroke effect.
 *
 * Orientation: each glyph gets a full (right, forward, normal) frame
 * computed from the topology at its square, with the forward direction
 * flipped for black so the two armies visibly face each other.  On a
 * flat board this is a no-op (everything faces +z); on a cylinder the
 * glyphs wrap around the tube and stay readable from the camera side.
 */

import { useMemo } from "react";
import { Text } from "@react-three/drei";
import { Color, type Square } from "../engine/types";
import { useGameStore } from "../store/gameStore";
import { PIECE_LIFT, PIECE_SCALE, theme } from "../styles/theme";
import { pieceFrame, type Frame } from "./geometry";

// Hoisted so R3F sees the same function identity across renders and
// skips the property write after the first diff.  See the raycast=
// comment on <Text> below for why pieces need to be click-through.
const noRaycast = () => null;

export function Pieces3D() {
  const topology = useGameStore((s) => s.topology);
  const pieces = useGameStore((s) => s.gameState.pieces);
  const pieceDefs = useGameStore((s) => s.pieceDefs);

  // On flat/cylinder this is just PIECE_LIFT.  On a torus the inner
  // ring is a saddle — the tangent plane dips below the surface along
  // the rank axis — and sagittaClearance() adds exactly enough extra
  // lift for the glyph edges to clear it.  See the method's docblock
  // for the geometry.  Computed once per topology, not per piece,
  // because we use the worst-case (inner-equator) curvature rather
  // than the per-square value: a single lift for the whole board keeps
  // pieces at a consistent visual altitude instead of bobbing up and
  // down as you traverse the tube.
  const lift = PIECE_LIFT + topology.sagittaClearance(PIECE_SCALE / 2);

  // Compute frames INSIDE the memo so the whole thing is stable
  // between React renders that don't touch `pieces`.  R3F prop-diffs
  // each `position`/`quaternion` tuple by element, so passing the
  // same numbers next frame is a no-op on the three side.
  const placements = useMemo(() => {
    const out: Array<{
      key: string;
      glyph: string;
      fill: string;
      stroke: string;
      frame: Frame;
    }> = [];
    for (const [key, p] of pieces) {
      const [f, r] = key.split(",").map(Number) as [number, number];
      const sq: Square = [f, r];
      const def = pieceDefs.get(p.typeId);
      const isWhite = p.color === Color.WHITE;
      // Glyph from the piece catalog; fallback to a '?' so an unknown
      // piece type (schema permits them, engine can't move them yet)
      // is still visible.
      const glyph = def
        ? isWhite
          ? def.glyphs.white
          : def.glyphs.black
        : "?";
      // Body in the piece's own colour, outline in the opponent's.
      // The outline isn't decorative — a #FFFFFF white piece on the
      // #E8D5B5 light tile is near-invisible without a dark edge,
      // and the symmetric case (#2D2D2D black piece on the #8B6F47
      // dark tile) is only marginally better.  Swapping the two
      // theme colours gives both armies the same contrast behaviour.
      out.push({
        key,
        glyph,
        fill: isWhite ? theme.whitePiece : theme.blackPiece,
        stroke: isWhite ? theme.blackPiece : theme.whitePiece,
        frame: pieceFrame(topology, sq, p.facing, lift),
      });
    }
    return out;
  }, [topology, pieces, pieceDefs, lift]);

  return (
    <group name="pieces">
      {placements.map(({ key, glyph, fill, stroke, frame }) => (
        // position + quaternion with matrixAutoUpdate left at default
        // (true).  Three recomposes `matrix` from these every frame
        // inside updateMatrix(), which also sets the
        // matrixWorldNeedsUpdate flag, which makes matrixWorld
        // actually propagate.  Do NOT switch this back to
        // `matrix={...} matrixAutoUpdate={false}` — see the Frame
        // docblock in geometry.ts for the trap.
        //
        // (Still keyed by square, so a move = unmount+remount.  That's
        // fine for correctness but precludes smooth slide animations;
        // the v1.1 fix is a stable per-piece `id` assigned at
        // position-load time.)
        <group
          key={key}
          position={frame.position as [number, number, number]}
          quaternion={frame.quaternion as [number, number, number, number]}
        >
          <Text
            fontSize={PIECE_SCALE}
            anchorX="center"
            anchorY="middle"
            // Solid body in the piece's colour, contrast outline in
            // the opponent's.  Two rejected alternatives, both tried:
            //
            //   fillOpacity={0} + outline only — troika's SDF outline
            //   extends OUTward from the glyph edge, so at width 0.04
            //   fine features spaced ~6% of glyph height apart
            //   (queen's crown teeth, bishop's mitre slash) fuse.
            //   The outline becomes the shape; details gone.
            //
            //   fill + same-colour outline — white-on-white on the
            //   white army.  Zero contrast.  This is what the old
            //   `color="#00000000"` accidentally shipped: THREE.Color
            //   parse-fails 8-digit RGBA to opaque white, and
            //   theme.whitePiece is also #FFFFFF, so white pieces
            //   were a featureless wash the whole time.  Black pieces
            //   happened to read OK because their #2D2D2D outline
            //   contrasted against the accidental white fill — right
            //   shape, wrong army.
            color={fill}
            outlineColor={stroke}
            outlineWidth={0.04}
            // Pieces are decorative; the tile underneath is the click
            // target.  Without this, troika's own raycast() hit-tests
            // the full blockBounds rect (Text.js:734 — not individual
            // opaque pixels), and that hit sits closer to the camera
            // than the tile by PIECE_LIFT.  In play that's invisible
            // because clicking your own piece selects it either way.
            // But the erase brush in editor mode needs to click
            // THROUGH a piece to delete it: pointerdown lands on the
            // Text mesh, the tile's tap-gesture never arms, pointerup
            // has nothing to disarm, click silently dropped.  Nulling
            // raycast takes the mesh out of the intersection list
            // entirely — you click the tile, full stop.
            raycast={noRaycast}
            // Depth-test against the shell so far-side pieces are
            // hidden.  troika-text defaults to depthTest=true but
            // we set it explicitly for documentation value.
            material-depthTest={true}
            material-depthWrite={true}
          >
            {glyph}
          </Text>
        </group>
      ))}
    </group>
  );
}
