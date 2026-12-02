import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const pkg = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

/**
 * Tests run against workspace source rather than build output, so a failing test
 * points at the line you are editing. The aliases mirror each package's
 * `exports` entry.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@veyso/core": pkg("core"),
      "@veyso/database": pkg("database"),
      "@veyso/timeline": pkg("timeline"),
      "@veyso/media": pkg("media"),
      "@veyso/providers": pkg("providers"),
      // Longest first: an alias matches by prefix, so the bare package would swallow the subpath.
      "@veyso/remotion/fonts-inline": fileURLToPath(
        new URL("./packages/remotion/src/generated/inline-fonts.ts", import.meta.url),
      ),
      "@veyso/remotion": fileURLToPath(new URL("./packages/remotion/src/index.ts", import.meta.url)),
      "@veyso/api": fileURLToPath(new URL("./apps/api/src/server.ts", import.meta.url)),
      // A dependency of `apps/web`, not of the root, and pnpm's strict layout
      // means a test at the root cannot see it. It shares the root's React (one
      // copy in the store), so a router context made in a test is the one the
      // component reads.
      "react-router-dom": fileURLToPath(new URL("./apps/web/node_modules/react-router-dom", import.meta.url)),
    },
  },
  test: {
    // `tsx` as well, so a component can be asserted on as markup rather than
    // through a string of `createElement` calls.
    include: ["tests/**/*.test.ts?(x)", "packages/**/*.test.ts?(x)", "apps/**/src/**/*.test.ts?(x)"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node",
    /**
     * One file at a time, because they share one database.
     *
     * Several suites write real rows, and some of them assert on state that is
     * global by nature: `claimUnownedProjects` only adopts while exactly one
     * account exists, so any other suite holding a user makes it a no-op and
     * the test reads as a regression. A `VoiceAsset` foreign key failed three
     * times in one day for the same reason.
     *
     * Flaky is worse than slow. Both of those passed on a re-run, which is the
     * failure mode that teaches people to re-run rather than to look — and
     * these are the suites guarding ownership and billing, where a test nobody
     * trusts is a test nobody reads.
     *
     * It costs about eleven seconds on a thousand tests.
     */
    fileParallelism: false,
    testTimeout: 20_000,
    env: { NODE_ENV: "test", PROVIDERS: "mock" },
  },
});
