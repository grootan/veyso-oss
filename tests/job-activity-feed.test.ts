import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { JOB_ACTIVITY_LABELS } from "../apps/web/src/lib/jobActivity.js";

/**
 * What the nav bar announces, and what it keeps to itself.
 *
 * The bar exists to answer one question — "did the thing I pressed do
 * anything" — because work happens in a worker and the screen you are looking
 * at goes quietly out of date. That makes it a feed of work somebody is
 * waiting for, which is not the same as a feed of every row in the job table.
 *
 * `thumbnail` proved the difference. It refreshes a tile on the dashboard
 * after an edit, it runs on every timeline save, and nobody is waiting for it
 * — but it went into the feed like anything else, so a pulsing chip reading
 * "thumbnail" appeared every time somebody typed in the editor.
 */
const ROUTES = join(import.meta.dirname ?? __dirname, "../apps/api/src/routes/projects.ts");

describe("the active-jobs feed", () => {
  it("leaves cosmetic work out", () => {
    const text = readFileSync(ROUTES, "utf8");
    const start = text.indexOf('app.get("/api/jobs/active"');
    expect(start).toBeGreaterThan(0);
    const block = text.slice(start, start + 1400);
    expect(block).toContain('notIn: ["thumbnail"]');
  });

  it("has a label for every kind it does announce", () => {
    // The inverse of the rule above: a type that reaches the bar must have
    // words written for it, because the fallback is deliberately generic and a
    // real job described as "Working" tells nobody anything.
    for (const type of ["process", "script", "voice", "autocut", "proxy", "vision", "render"]) {
      expect(JOB_ACTIVITY_LABELS[type], `no label for ${type}`).toBeTruthy();
    }
  });

  it("says nothing about a kind it has no words for", () => {
    // Not the enum value. That is how "thumbnail" reached the nav bar.
    expect(JOB_ACTIVITY_LABELS.thumbnail).toBeUndefined();
  });

  it("never renders a raw job type", () => {
    const text = readFileSync(
      join(import.meta.dirname ?? __dirname, "../apps/web/src/components/JobStatus.tsx"),
      "utf8",
    );
    expect(text).not.toContain("?? first.type");
    expect(text).toContain('?? "Working"');
  });
});
