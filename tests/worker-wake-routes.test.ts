import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Jobs written inside a transaction skip `jobQueue.enqueue`, so nothing hears
 * about them and a stopped worker stays stopped until the minute's check. Each
 * such route has to say so itself, once the transaction has committed — or
 * say why not, with a "no announce:" comment, for a job written already done.
 */
const routes = join(import.meta.dirname, "../apps/api/src/routes");

describe("routes that write jobs themselves", () => {
  const files = readdirSync(routes).filter((name) => name.endsWith(".ts"));

  it.each(files)("%s announces every job it writes in a transaction", (name) => {
    const source = readFileSync(join(routes, name), "utf8");
    const written = source.match(/\btx\.job\.create\(/g)?.length ?? 0;
    const announced =
      (source.match(/\bjobQueue\.announce\(\)/g)?.length ?? 0) + (source.match(/\/\/ no announce:/g)?.length ?? 0);
    expect(announced).toBeGreaterThanOrEqual(written);
  });
});
