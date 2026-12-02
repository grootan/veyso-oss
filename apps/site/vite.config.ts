import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The marketing site. Deliberately thinner than `apps/web`'s config: it has no
 * API to proxy and imports nothing from `packages/*`, so there are no aliases
 * and no dev-server proxy. What it does share is the output shape — hashed
 * bundles under `/assets/` so nginx can cache them forever.
 */
export default defineConfig({
  plugins: [react()],
  server: { port: 5174 },
  build: {
    outDir: "dist",
    // A marketing page is judged on first paint; the map is worth the bytes
    // in CI only, so it stays off the served payload.
    sourcemap: false,
    target: "es2020",
  },
});
