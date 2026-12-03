import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

const workspace = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** In dev, `/v/<slug>` and `/e/<slug>` are the player page, as the production server serves them. */
const playerPages = (): Plugin => ({
  name: "player-pages",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && /^\/(v|e)\//.test(req.url)) req.url = "/player.html";
      next();
    });
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), playerPages()],
  resolve: {
    // Workspace packages ship TypeScript source, so Vite compiles them with the
    // app rather than requiring a build step between every edit.
    alias: {
      "@veyso/core": workspace("../../packages/core/src/index.ts"),
      "@veyso/timeline": workspace("../../packages/timeline/src/index.ts"),
      // Longest first: Vite matches an alias by prefix, so the bare package
      // name would otherwise swallow the subpath.
      "@veyso/remotion/fonts": workspace("../../packages/remotion/src/fonts.ts"),
      "@veyso/remotion": workspace("../../packages/remotion/src/index.ts"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      // The browser talks to one origin; the API and its assets are proxied so
      // there is no CORS dance and no API URL baked into the bundle.
      "/api": { target: process.env.API_URL ?? "http://localhost:3000", changeOrigin: true },
      "/assets": { target: process.env.API_URL ?? "http://localhost:3000", changeOrigin: true },
      "/health": { target: process.env.API_URL ?? "http://localhost:3000", changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    // `/assets/` belongs to the API, which serves uploaded and rendered media
    // there. Emitting the JS/CSS bundle into the same path would make the
    // reverse proxy send requests for the app itself to the API.
    assetsDir: "static",
    rollupOptions: {
      input: { main: workspace("./index.html"), player: workspace("./player.html") },
      output: {
        // React gets its own chunk, because otherwise Rollup moves it in with
        // whichever library imports it first.
        manualChunks: (id) => {
          if (id.includes("/node_modules/react/")) return "react";
          return undefined;
        },
      },
    },
  },
});
