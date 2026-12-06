import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configJs } from "../scripts/site-config.mjs";
import { BANNED } from "./site-banned.js";

/**
 * What GitHub Pages is handed: the config the build writes, and the files it
 * serves. The dist checks run only after `pnpm site:build`.
 */

const dist = join(import.meta.dirname, "..", "apps", "site", "dist");

describe("configJs", () => {
  it("writes an empty key, never a template or undefined, when the variable is blank", () => {
    expect(configJs({})).toBe('window.VEYSO_SITE_CONFIG = {"posthogKey":"","posthogHost":""};\n');
  });

  it("carries the key and host when they are set", () => {
    const out = configJs({ VEYSO_POSTHOG_KEY: "phc_x", VEYSO_POSTHOG_HOST: "https://eu.i.posthog.com" });
    expect(out).toContain('"posthogKey":"phc_x"');
    expect(out).toContain('"posthogHost":"https://eu.i.posthog.com"');
  });

  it("escapes a value so it cannot break out of the script", () => {
    expect(configJs({ VEYSO_POSTHOG_KEY: '"</script>' })).not.toContain("</script>");
  });
});

// Missing dist is a skip locally but a failure where SITE_DIST_REQUIRED is set
// (the Pages workflow), so a build that wrote nothing cannot pass unnoticed.
describe.skipIf(!existsSync(join(dist, "index.html")) && !process.env.SITE_DIST_REQUIRED)("the built site", () => {
  const text = (name: string) => readFileSync(join(dist, name), "utf8");

  it("has a 404 page with real text, a link home and a link to the repo", () => {
    const html = text("404.html");
    const words = html
      .replace(/<script[\s\S]*?<\/script>/g, "")
      .replace(/<style[\s\S]*?<\/style>/g, "")
      .replace(/<[^>]+>/g, " ")
      .trim();
    expect(words.length).toBeGreaterThan(200);
    expect(html).toContain('href="/"');
    expect(html).toContain("https://github.com/grootan/veyso-oss");
  });

  it("keeps the 404 page out of the index and out of the listings", () => {
    expect(text("404.html")).toMatch(/<meta name="robots" content="noindex"/);
    expect(text("sitemap.xml")).not.toContain("404");
    expect(text("llms.txt")).not.toContain("404");
    expect(text("index.html")).not.toContain('content="noindex"');
  });

  it("has a CNAME for veyso.io", () => {
    expect(text("CNAME")).toBe("veyso.io\n");
  });

  it("has a config.js that turns analytics off or carries both halves", () => {
    expect(text("config.js")).toMatch(/^window\.VEYSO_SITE_CONFIG = \{.*\};\n$/);
    expect(text("config.js")).not.toContain("${");
  });

  it("carries no hosted-service copy in any prerendered page", () => {
    const files = [...readdirSync(dist).filter((name) => name.endsWith(".html")), "llms.txt"];
    expect(files).toContain("404.html");
    for (const name of files) {
      const hit = text(name)
        .split("\n")
        .find((line) => BANNED.test(line));
      expect(hit, `${name}: ${hit}`).toBeUndefined();
    }
  });
});
