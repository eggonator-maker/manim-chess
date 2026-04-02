/**
 * Rotate / flip controls + the global keyboard listener.
 *
 * The keyboard handler is mounted here (rather than on the Board)
 * because it's only meaningful while a piece is selected, and this
 * component only renders when that's true — so the listener's
 * lifecycle matches its relevance.  One less "if selectedPiece"
 * guard to forget.
 *
 *   R          → rotate clockwise
 *   Shift+R    → rotate anticlockwise
 *   F          → flip (mirror)
 *   Esc        → deselect
 *   Ctrl/Cmd+Z → undo
 *
 * We skip the handler when focus is in a text input so typing a
 * variant name with "r" in it doesn't spin the ghost.
 */

import { useEffect } from "react";
import { useGameStore } from "../store/gameStore";

function isTextInput(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
}

export function OrientationControls() {
  const selectedPiece = useGameStore((s) => s.selectedPiece);
  const orientation = useGameStore((s) => s.orientation);
  const shapes = useGameStore((s) => s.shapes);
  const rotate = useGameStore((s) => s.rotate);
  const flip = useGameStore((s) => s.flip);
  const selectPiece = useGameStore((s) => s.selectPiece);
  const undo = useGameStore((s) => s.undo);

  // Keyboard.  Bound at document level so it works regardless of
  // focus.  Re-bound whenever the action refs change (they don't —
  // Zustand actions are stable — but ESLint doesn't know that).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTextInput(e.target)) return;

      // Undo works whether or not something's selected.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
        return;
      }

      // Everything else is selection-contingent.
      if (selectedPiece === null) return;

      switch (e.key) {
        case "r":
        case "R":
          e.preventDefault();
          rotate(e.shiftKey ? -1 : 1);
          break;
        case "f":
        case "F":
          e.preventDefault();
          flip();
          break;
        case "Escape":
          e.preventDefault();
          selectPiece(null);
          break;
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedPiece, rotate, flip, selectPiece, undo]);

  // No piece picked → nothing to show.  The keyboard listener above
  // has already been torn down by the effect cleanup (selectedPiece
  // is a dep), so undo still works — we want Ctrl+Z available
  // unconditionally.  Fix: mount the effect outside the early return.
  // Which it is — hooks run before this line.  We're fine.
  if (selectedPiece === null) return null;

  const shape = shapes.get(selectedPiece);
  const nOrient = shape?.orientations.length ?? 1;
  // Flipping a symmetric piece is a no-op (flipIndex[i] === i).  Grey
  // the button so the user doesn't wonder why nothing happened.
  const canFlip = shape !== undefined && shape.flipIndex[orientation] !== orientation;

  return (
    <div className="orient-controls">
      <button
        type="button"
        onClick={() => rotate(-1)}
        disabled={nOrient <= 1}
        title="Rotate anticlockwise (Shift+R)"
      >
        ⟲
      </button>
      <button
        type="button"
        onClick={() => rotate(1)}
        disabled={nOrient <= 1}
        title="Rotate clockwise (R)"
      >
        ⟳
      </button>
      <button
        type="button"
        onClick={flip}
        disabled={!canFlip}
        title={canFlip ? "Flip (F)" : "Piece is symmetric — flip does nothing"}
      >
        ⇋
      </button>
      <span className="orient-hint">
        {orientation + 1}/{nOrient} · R rotate · F flip · Esc cancel
      </span>
    </div>
  );
}
