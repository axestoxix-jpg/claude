import { defineConfig } from "vite";

export default defineConfig({
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    proxy: {
      "/ws": { target: "ws://127.0.0.1:3000", ws: true },
      "/api": { target: "http://127.0.0.1:3000" },
      "/health": { target: "http://127.0.0.1:3000" }
    }
  },
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          "vendor-three": ["three"],
          "vendor-rapier": ["@dimforge/rapier3d-compat"],
          "vendor-discord": ["@discord/embedded-app-sdk"]
        }
      }
    }
  }
});