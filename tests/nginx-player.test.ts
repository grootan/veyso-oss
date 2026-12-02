import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const conf = readFileSync(join(import.meta.dirname, "../docker/nginx.conf.template"), "utf8");
const block = (opener: string): string => {
  const start = conf.indexOf(opener);
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = conf.indexOf("{", start); i < conf.length; i++) {
    if (conf[i] === "{") depth++;
    if (conf[i] === "}" && --depth === 0) return conf.slice(start, i + 1);
  }
  throw new Error(`unclosed ${opener}`);
};

describe("nginx and the player", () => {
  it("serves the link with the player page and keeps it unframeable by others", () => {
    const link = block("location ^~ /v/");
    expect(link).toContain("/player.html");
    expect(link).toContain(`frame-ancestors 'self'`);
  });
  it("serves the embed with the player page and lets any site frame it", () => {
    const embed = block("location ^~ /e/");
    expect(embed).toContain("/player.html");
    // No frame-ancestors at all: "*" would refuse a page opened from disk or a sandboxed preview.
    expect(embed).not.toContain("frame-ancestors");
    expect(embed).not.toContain("X-Frame-Options");
  });
  it("stops other sites framing the app", () => {
    expect(block("location / {")).toContain(`frame-ancestors 'self'`);
  });
});
