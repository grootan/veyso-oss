import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every button has to look like one.
 *
 * `.btn` in `styles.css` is layout alone — height, padding, radius, and a
 * border that is explicitly transparent. It paints no background and no edge,
 * so an element carrying only `btn` renders as plain text that happens to be
 * clickable. The variants (`btn-primary`, `btn-secondary`, `btn-danger`,
 * `btn-ghost`) are what make it visible.
 *
 * Found twice by eye, on two different screens, which is twice too many for
 * something a string comparison can catch.
 */
const WEB = join(import.meta.dirname, "..", "apps", "web", "src");

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return entry.endsWith(".tsx") ? [path] : [];
  });
}

describe("buttons that paint nothing", () => {
  it("never uses .btn without a variant", () => {
    const offenders: string[] = [];

    for (const path of sources(WEB)) {
      const text = readFileSync(path, "utf8");
      // `className="btn"` exactly: the whole attribute, nothing after it. A
      // template literal or a longer class list is somebody composing, and
      // this cannot judge those — the bare literal is the one that is always
      // wrong.
      for (const match of text.matchAll(/className="btn"/g)) {
        const line = text.slice(0, match.index).split("\n").length;
        offenders.push(`${path.slice(path.indexOf("apps/web"))}:${line}`);
      }
    }

    expect(offenders, `these render as plain text:\n${offenders.join("\n")}`).toEqual([]);
  });
});
