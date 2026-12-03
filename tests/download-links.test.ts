import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Links that are meant to save a file, and do.
 *
 * The HTML `download` attribute only works same-origin. `/assets/*` is
 * same-origin on local storage and is not on object storage, where it answers
 * with a signed URL on another host — so the attribute is ignored, the browser
 * follows the redirect, and the file opens instead of saving. The
 * `?download` query asks the asset route for a Content-Disposition, which is
 * the one instruction that survives the hop, and it names the file from the
 * asset row rather than from the URL.
 *
 * Found twice by hand on two different screens, which is twice too many for
 * something a string comparison catches. `src` is deliberately not covered:
 * a video element playing an asset inline must *not* ask for a
 * Content-Disposition.
 */
const WEB = join(import.meta.dirname, "..", "apps", "web", "src");

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return entry.endsWith(".tsx") ? [path] : [];
  });
}

describe("asset links that save rather than open", () => {
  it("always carry ?download", () => {
    const offenders: string[] = [];

    for (const path of sources(WEB)) {
      const text = readFileSync(path, "utf8");
      for (const match of text.matchAll(/href=\{`\/assets\/[^`]*`\}/g)) {
        if (match[0].includes("?download")) continue;
        const line = text.slice(0, match.index).split("\n").length;
        offenders.push(`${path.slice(path.indexOf("apps/web"))}:${line}  ${match[0]}`);
      }
    }

    expect(offenders, `these open instead of saving:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("does not demand it of links that merely play one", () => {
    // The guard above must not push somebody into adding `?download` to a
    // `<video src>`, which would make the player try to save the file.
    const strip = readFileSync(join(WEB, "launch", "VersionStrip.tsx"), "utf8");
    expect(strip).toMatch(/launchVideoUrl\(selected\.videoUrl/);
    expect(strip).toMatch(/src=\{src\}/);
    expect(strip).toMatch(/href=\{version\.downloadUrl\}/);
  });
});
