import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/global.css";

// No console filter — we don't ship three.js/troika so there's no
// boot-time font-parser noise to suppress.  Plain mount.

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
