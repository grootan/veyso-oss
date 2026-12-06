import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { QUICK_START, README_URL, REPO_URL, SECURITY_URL } from "../apps/site/src/links.js";

const SRC = join(__dirname, "..", "apps", "site", "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("site links", () => {
  it("points every start button at the repository", () => {
    expect(REPO_URL).toBe("https://github.com/grootan/veyso-oss");
    expect(README_URL).toBe("https://github.com/grootan/veyso-oss#readme");
    expect(SECURITY_URL).toBe("https://github.com/grootan/veyso-oss/blob/main/SECURITY.md");
  });

  it("gives a quick start that ends in docker compose up", () => {
    expect(QUICK_START.at(-1)).toBe("docker compose up");
    expect(QUICK_START[0]).toBe(`git clone ${REPO_URL}`);
  });

  it("leaves no source file in the site pointing at the app or the old form", () => {
    const stale = /startUrl|appUrl|interestEndpoint|\/api\/interest/;
    const offenders = files(SRC)
      .filter((path) => /\.(ts|tsx)$/.test(path))
      .filter((path) => stale.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });
});
