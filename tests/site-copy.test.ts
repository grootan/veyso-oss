import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { QUESTIONS } from "../apps/site/src/sections/Faq.js";
import { offendingLines } from "./site-banned.js";

const site = join(import.meta.dirname, "..", "apps", "site");

describe("site copy", () => {
  it("says nothing about the hosted service anywhere in the site's source or public files", () => {
    const skip = (path: string) =>
      path.includes("node_modules") ||
      path.startsWith(join(site, "dist")) ||
      path.startsWith(join(site, "src", "legal")) ||
      path === join(site, "public", "config.js");
    const offending = offendingLines(
      [join(site, "src"), join(site, "public"), join(site, "index.html")].filter(Boolean),
      skip,
    );
    expect(offending).toEqual([]);
  });

  it("answers what it costs and what it needs, in the FAQ", () => {
    const qs = QUESTIONS.map(([q]) => q.toLowerCase());
    expect(qs.some((q) => q.includes("free"))).toBe(true);
    expect(qs.some((q) => q.includes("run it") || q.includes("need"))).toBe(true);
  });
});
