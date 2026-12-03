import React from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server.js";
import { Settings } from "../apps/web/src/routes/Settings.js";

const WEB_SRC = join(__dirname, "../apps/web/src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

describe("the web app opens with no account", () => {
  it("Settings shows no account, team, billing or recorder-pairing section", () => {
    const html = renderToStaticMarkup(
      <StaticRouter location="/settings">
        <Settings />
      </StaticRouter>,
    );
    const text = html.replace(/<[^>]*>/g, " ");
    expect(text).toContain("Brand");
    expect(text).not.toMatch(/\bsign[ -]?in\b|\bsign[ -]?out\b|\bcredits?\b|\btop[ -]?up\b|\bteam\b|\bpair(ing)?\b/i);
  });

  it("web app source has no forbidden copy", () => {
    const files = sourceFiles(WEB_SRC).filter((path) => /\.(tsx?|css)$/.test(path));
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.filter((path) => {
      const source = readFileSync(path, "utf8");
      return (
        /\bsign[ -]?in\b|\btop[ -]?up\b|out of credits|\bupgrade\b/i.test(source) || source.includes("@propelauth")
      );
    });
    expect(offenders.map((path) => path.slice(WEB_SRC.length + 1))).toEqual([]);
  });
});
