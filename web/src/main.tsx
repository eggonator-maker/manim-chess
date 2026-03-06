import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/app.css";

// ---------------------------------------------------------------------------
// Third-party console noise filter.
//
// troika-three-text vendors a fork of Typr.js for OpenType parsing.  On
// first render, troika fetches its default Roboto WOFF, and Roboto has
// GPOS/GSUB layout tables with LookupType entries (5/6/8) that Typr
// doesn't implement.  The parser logs and carries on — those tables are
// for contextual glyph positioning/substitution (ligatures, mark
// attachment), which the six chess-codepoint glyphs we draw never hit.
// Rendering is correct; only the console is noisy.
//
// Scoped as tightly as possible:
//   - Only `console.debug`.  `.warn` and `.error` are left wide open —
//     anything three.js or React escalates to that level still surfaces.
//   - First-arg match on the exact string Typr emits, verified against
//     `node_modules/troika-three-text/libs/typr.factory.js` line 5.
//     A troika version bump that changes the wording (or, ideally,
//     drops the log) will make this filter a harmless no-op, not a
//     blackhole — the message just starts showing up again and we
//     re-check whether it's still benign.
//
// Alternatives rejected:
//   - Ship a font without those tables: bundle weight + asset pipeline
//     work for four lines of boot-time debug spam.
//   - Patch typr.factory.js via `patch-package`: tighter, but the patch
//     file is itself a maintenance surface that has to be re-diffed on
//     every troika bump.  A console.debug wrapper is cheaper to rip
//     out the day troika fixes it upstream.
// ---------------------------------------------------------------------------

const _debug = console.debug.bind(console);
console.debug = (...args: unknown[]) => {
  const head = args[0];
  if (
    typeof head === "string" &&
    (head.startsWith("unsupported GPOS table") ||
      head.startsWith("unsupported GSUB table"))
  ) {
    return;
  }
  _debug(...args);
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
