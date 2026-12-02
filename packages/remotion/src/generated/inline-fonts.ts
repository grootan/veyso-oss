import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { bookendFonts, nearestWeight } from "@veyso/core";

/**
 * Bundled typefaces, as bytes.
 *
 * A generated page runs in a sandboxed iframe at an opaque origin, inside a
 * container with no outbound network. It therefore cannot fetch a font from a
 * CDN, and it cannot fetch the bundled font files the parent document uses
 * either — those are same-origin requests the sandbox will not make. Either
 * the faces arrive inside the page or the page draws in Liberation Sans, which
 * is the kind of wrong that looks like a deliberate choice.
 *
 * This is Node-only and deliberately not exported from the package index,
 * which the web app imports in a browser.
 */

const require_ = createRequire(import.meta.url);

/** The families a generated page may ask for, with the weights each really has. */
export const generatedFontCatalogue = bookendFonts.map((font) => ({
  family: font.family,
  category: font.category,
  weights: font.weights,
}));

/**
 * `@font-face` rules for the families asked for, with the woff2 inlined.
 *
 * Built from Fontsource's own stylesheet rather than assembled by hand: the
 * family name, weight and style are read from the file that ships with the
 * face, so a package that renames a file or corrects a weight stays correct
 * here without anybody noticing it had to.
 *
 * An unknown family is skipped rather than throwing. A model will occasionally
 * ask for Helvetica, and losing one face to a fallback is a worse-looking
 * video; throwing is no video at all.
 */
export function inlineFontFaces(families: readonly string[], weights: readonly number[] = [400, 700]): string {
  const blocks: string[] = [];
  const seen = new Set<string>();

  for (const wanted of families) {
    const font = bookendFonts.find((one) => one.family.toLowerCase() === wanted.trim().toLowerCase());
    if (!font) continue;

    for (const weight of weights) {
      // The library is not uniform — a display face ships one weight — and a
      // browser asked for an 800 that does not exist synthesises a smeared
      // bold rather than declining.
      const real = nearestWeight(font.weights, weight);
      const key = `${font.id}-${real}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const css = faceCss(font.id, real);
      if (css) blocks.push(css);
    }
  }

  return blocks.join("\n");
}

/** One Fontsource stylesheet, with its woff2 turned into a data URI. */
function faceCss(id: string, weight: number): string | null {
  let base: string;
  try {
    base = dirname(require_.resolve(`@fontsource/${id}/package.json`));
  } catch {
    return null;
  }

  let css: string;
  try {
    css = readFileSync(join(base, `latin-${weight}.css`), "utf8");
  } catch {
    return null;
  }

  const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(css)?.[1];
  if (!file) return null;

  let bytes: Buffer;
  try {
    bytes = readFileSync(join(base, "files", file));
  } catch {
    return null;
  }

  return (
    css
      // One source, not two. The woff hanging off the end of every Fontsource
      // rule is a fallback for browsers this never runs in, and inlining it
      // would double the page for nothing.
      .replace(/src:[^;]+;/, `src: url(data:font/woff2;base64,${bytes.toString("base64")}) format('woff2');`)
      // `swap` renders a fallback while the face loads. The bytes are already
      // here, but a swap that resolves one frame late is a frame in the wrong
      // typeface, and every frame is kept.
      .replace(/font-display:\s*[^;]+;/, "font-display: block;")
  );
}
