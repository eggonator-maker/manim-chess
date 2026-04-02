import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Single switch for every container-only knob.  Set by Dockerfile/compose,
// unset on bare-metal `npm run dev`.  Same pattern as ../web/vite.config.ts
// minus the /api + /ws proxies — blocks is frontend-only until the server
// phase lands.
const inDocker = process.env.IN_DOCKER === "1";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  server: {
    // Vite defaults to 127.0.0.1 → container's published port forwards to
    // nothing.  `true` → 0.0.0.0 so the compose port-map can reach it.
    host: inDocker ? true : "localhost",

    port: 5477, // chess is on 5442; 5443 collides with a stray on this host
    strictPort: true,

    watch: {
      // Docker Desktop on macOS: bind-mount inotify doesn't cross the VM
      // boundary reliably.  Polling is the only HMR that actually fires.
      // Off natively — no reason to burn CPU when native inotify works.
      usePolling: inDocker,
      interval: 300,
    },
  },
});
