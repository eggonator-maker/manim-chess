import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Single switch for every container-only knob.  Set by Dockerfile/compose,
// unset on bare-metal `npm run dev`.  Keeping this as one env var (rather
// than three) means there's one place to look when debugging "why does
// HMR work natively but not in the container" or vice-versa.
const inDocker = process.env.IN_DOCKER === "1";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  server: {
    // Vite defaults to binding 127.0.0.1.  Inside a container that means
    // the published port forwards to nothing.  `true` → 0.0.0.0.
    host: inDocker ? true : "localhost",

    port: 5192,
    strictPort: true,

    watch: {
      // Docker Desktop on macOS runs a Linux VM; bind-mount inotify
      // events don't reliably cross the VM boundary.  Without polling,
      // saving a file on the host produces *nothing* in the container
      // and HMR just silently never fires.  Polling burns a bit of CPU
      // but it's the only reliable option — we keep it off natively.
      usePolling: inDocker,
      interval: 300,
    },

    // HMR's WebSocket: the in-page client derives the WS URL from
    // window.location by default.  Since compose maps 5192→5192 with no
    // proxy in between, the default Just Works and we don't need an
    // explicit `hmr.clientPort`.  If you ever put a reverse proxy in
    // front of the dev container, THIS is the block you'll need to add.
  },
});
