import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const dist = join(import.meta.dirname, "../apps/web/dist");
const built = existsSync(join(dist, "player.html"));

/** Run after `pnpm --filter @veyso/web build`; skipped when there is no build. */
describe.skipIf(!built)("the player bundle", () => {
  it("loads under 80 kB of JavaScript, gzipped, and none of the app's heavy code", () => {
    const html = readFileSync(join(dist, "player.html"), "utf8");
    const scripts = new Set<string>();
    for (const [, src] of html.matchAll(/(?:src|href)="\/(static\/[^"]+\.js)"/g)) scripts.add(src!);
    // Follow static imports one level at a time.
    const queue = [...scripts];
    while (queue.length) {
      const file = queue.shift()!;
      const code = readFileSync(join(dist, file), "utf8");
      for (const [, dep] of code.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) {
        const path = `static/${dep}`;
        if (!scripts.has(path)) {
          scripts.add(path);
          queue.push(path);
        }
      }
    }
    const total = [...scripts].reduce((sum, file) => sum + gzipSync(readFileSync(join(dist, file))).length, 0);
    expect(total).toBeLessThan(80 * 1024);
    expect([...scripts].some((file) => /propelauth|remotion/i.test(file))).toBe(false);
    expect(readdirSync(join(dist, "static")).length).toBeGreaterThan(0);
  });
});
