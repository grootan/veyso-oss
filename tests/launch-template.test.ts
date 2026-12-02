import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  bookendFonts,
  generatedVideoMaxSeconds,
  isLogoBigEnough,
  isLogoMimeType,
  minLogoPixels,
  pngSize,
  launchStyles,
  launchTemplates,
  logoDataUri,
  logoMimeTypes,
  maxLogoBytes,
  pickLaunchTemplate,
  sanitizeSvg,
  decodeEntities,
  iconSize,
  wordmarkFor,
} from "@veyso/core";

/**
 * The look a launch video is made in, and the customer's mark inside it.
 *
 * Both sit behind the same wall: a generated page runs at an opaque origin in
 * a container with no network. Whatever it needs — the typefaces, the logo —
 * travels inside the page as bytes, or it is not there at all.
 */

describe("the templates", () => {
  it("names only families Veyso can inline", () => {
    // The one mistake here that is invisible until somebody watches the video.
    // A template naming a family we do not ship renders in Liberation Sans,
    // and nothing upstream fails.
    const known = new Set(bookendFonts.map((font) => font.family));
    for (const template of launchTemplates) {
      for (const [role, family] of Object.entries(template.fonts)) {
        expect(known.has(family), `${template.id}.${role}: ${family}`).toBe(true);
      }
    }
  });

  it("gives every template a distinct id", () => {
    const ids = launchTemplates.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names a fallback composition Veyso can actually draw", () => {
    // More looks than compositions. A look whose fallback is not one of the
    // three is a film that cannot be made at all when the page path fails,
    // which is the one moment the fallback exists for.
    for (const template of launchTemplates) {
      expect(launchStyles, template.id).toContain(template.fallback);
    }
  });

  it("keeps any length it asks for inside what can be rendered", () => {
    // A template may ask to be shorter — a sparse teaser is a different form
    // and does not stretch. It may not ask to be longer than the renderer will
    // take, and a length of zero is a blank file.
    for (const template of launchTemplates) {
      if (template.seconds === undefined) continue;
      expect(template.seconds, template.id).toBeGreaterThan(5);
      expect(template.seconds, template.id).toBeLessThanOrEqual(generatedVideoMaxSeconds);
    }
  });

  it("gives every template art direction worth putting in a prompt", () => {
    // The style block is the whole of what varies between films. A one-line
    // entry produces a video indistinguishable from the others.
    for (const template of launchTemplates) {
      expect(template.style.length, template.id).toBeGreaterThan(200);
    }
  });
});

describe("picking one", () => {
  it("can reach every template", () => {
    // Random, so the test drives the generator rather than sampling and
    // hoping. A pick that can only ever return three of four looks correct
    // for a long time.
    const reached = new Set<string>();
    for (let index = 0; index < launchTemplates.length; index += 1) {
      reached.add(pickLaunchTemplate(() => index / launchTemplates.length).id);
    }
    expect(reached.size).toBe(launchTemplates.length);
  });

  it("stays in range at both ends", () => {
    // Math.random() is [0, 1), but the generator is injectable and a value of
    // exactly 1 would index off the end — which reaches the prompt as the
    // word "undefined" rather than as an error.
    expect(pickLaunchTemplate(() => 0)).toBe(launchTemplates[0]);
    expect(pickLaunchTemplate(() => 1)).toBe(launchTemplates[launchTemplates.length - 1]);
    expect(pickLaunchTemplate(() => 0.999999999)).toBeDefined();
    expect(pickLaunchTemplate(() => -0.1)).toBe(launchTemplates[0]);
  });

  it("does not always return the same one", () => {
    const seen = new Set(Array.from({ length: 200 }, () => pickLaunchTemplate().id));
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("a logo that is an image", () => {
  it("accepts the formats a page can draw, and refuses the rest", () => {
    for (const mime of logoMimeTypes) expect(isLogoMimeType(mime), mime).toBe(true);
    // Charset parameters come back on real responses.
    expect(isLogoMimeType("image/svg+xml; charset=utf-8")).toBe(true);
    expect(isLogoMimeType("IMAGE/PNG")).toBe(true);

    // A site that serves its logo route as HTML is serving an error page.
    for (const mime of ["text/html", "image/gif", "application/pdf", "", null, undefined]) {
      expect(isLogoMimeType(mime), String(mime)).toBe(false);
    }
  });

  it("encodes bytes exactly as Node would, at every padding length", () => {
    // Hand-rolled because `Buffer` is Node's and this module is reachable from
    // the web app. Getting the padding wrong corrupts the tail of the image,
    // which for an SVG is the end of the markup — a logo that renders blank.
    for (let length = 0; length < 260; length += 1) {
      const bytes = new Uint8Array(randomBytes(length));
      const mine = logoDataUri(bytes, "image/png").split(",")[1];
      expect(mine, `length ${length}`).toBe(Buffer.from(bytes).toString("base64"));
    }
  });

  it("writes a data URI the page can use directly", () => {
    const uri = logoDataUri(new Uint8Array([1, 2, 3]), "image/svg+xml; charset=utf-8");
    // The charset has to go: it is not part of the type a data: URI names.
    expect(uri.startsWith("data:image/svg+xml;base64,")).toBe(true);
  });

  it("caps at a size that is a logo rather than a hero image", () => {
    // It travels inside every copy of the page.
    expect(maxLogoBytes).toBeLessThanOrEqual(512 * 1024);
  });
});

describe("a logo that is text", () => {
  const brand = (titleFont: string | null, name = "Acme") => ({ name, titleFont, bodyFont: null });

  it("keeps the site's own typeface when we have it", () => {
    const mark = wordmarkFor(brand("Figtree"), "Fallback");
    expect(mark).toMatchObject({ kind: "wordmark", text: "Acme", family: "Figtree", matched: true });
  });

  it("matches loosely, because sites write Inter Tight and Inter var", () => {
    for (const written of ["Inter Tight", "Inter var", "inter"]) {
      expect(wordmarkFor(brand(written), "Fallback"), written).toMatchObject({ family: "Inter", matched: true });
    }
  });

  it("substitutes within the category when the face is not one we have", () => {
    // The whole point of the mapping. A site set in a serif we cannot render
    // must not become Inter — a wordmark in the wrong *kind* of face is
    // somebody else's brand, not a neutral fallback.
    const mark = wordmarkFor(brand("Canela"), "Fallback");
    if (mark.kind !== "wordmark") throw new Error("expected a wordmark");
    expect(mark.matched).toBe(false);
    expect(bookendFonts.find((font) => font.family === mark.family)?.category).toBe("Serif");
  });

  it("admits the substitution rather than hiding it", () => {
    // `wanted` is kept so somebody can be told their font was not available,
    // instead of wondering why their video is not in it.
    const mark = wordmarkFor(brand("Canela"), "Fallback");
    if (mark.kind !== "wordmark") throw new Error("expected a wordmark");
    expect(mark.wanted).toBe("Canela");
  });

  it("falls back to the product name when the site names itself nothing", () => {
    const mark = wordmarkFor({ name: null, titleFont: null, bodyFont: null }, "Fallback");
    expect(mark).toMatchObject({ text: "Fallback", matched: false, wanted: null });
  });

  it("always names a family that can be inlined", () => {
    // Every branch, including the ones that found nothing.
    const known = new Set(bookendFonts.map((font) => font.family));
    for (const font of [null, "Canela", "Figtree", "Comic Sans MS", "SF Mono", "Times New Roman"]) {
      const mark = wordmarkFor(brand(font), "Fallback");
      if (mark.kind !== "wordmark") throw new Error("expected a wordmark");
      expect(known.has(mark.family), `${font} -> ${mark.family}`).toBe(true);
    }
  });
});

describe("somebody else's SVG", () => {
  /**
   * The logo is markup a customer's server chose, embedded in a page Veyso
   * renders. Drawing it through <img> already disables script and external
   * refs by specification — but the page around it is model-written, and a
   * page that inlines the markup instead would undo that without saying so.
   * This is the layer that does not depend on the model reading instructions.
   */
  it("removes scripts, however they are written", () => {
    for (const nasty of [
      '<svg><script>fetch("/steal")</script><circle/></svg>',
      '<svg><script src="x.js"/><circle/></svg>',
      "<svg><SCRIPT >alert(1)</SCRIPT><circle/></svg>",
      "<svg><script>alert(1)",
    ]) {
      const clean = sanitizeSvg(nasty);
      expect(clean.toLowerCase(), nasty).not.toContain("<script");
      expect(clean.toLowerCase(), nasty).not.toContain("alert(1)");
      expect(clean.toLowerCase(), nasty).not.toContain("fetch(");
    }
  });

  it("removes inline event handlers, quoted or not", () => {
    for (const nasty of [
      '<svg onload="alert(1)"><circle/></svg>',
      "<svg onload='alert(1)'><circle/></svg>",
      "<svg onload=alert(1)><circle/></svg>",
      '<svg><circle onmouseover="x()"/></svg>',
    ]) {
      expect(sanitizeSvg(nasty).toLowerCase(), nasty).not.toMatch(/\son[a-z]+\s*=/);
    }
  });

  it("removes foreignObject, which is how HTML gets inside an SVG", () => {
    const clean = sanitizeSvg('<svg><foreignObject><iframe src="x"/></foreignObject></svg>');
    expect(clean.toLowerCase()).not.toContain("foreignobject");
    expect(clean.toLowerCase()).not.toContain("iframe");
  });

  it("drops references that leave the document", () => {
    const clean = sanitizeSvg('<svg><image href="https://evil.example/t.png"/></svg>');
    expect(clean).not.toContain("evil.example");
  });

  it("keeps the references an SVG legitimately needs", () => {
    // Fragment references are how a shape points at its own gradient, and an
    // inline image is already inside the file. Stripping these would break
    // ordinary logos to no benefit.
    const markup = '<svg><rect fill="url(#grad)"/><use href="#icon"/><image href="data:image/png;base64,AA"/></svg>';
    const clean = sanitizeSvg(markup);
    expect(clean).toContain('href="#icon"');
    expect(clean).toContain("data:image/png;base64,AA");
    expect(clean).toContain("url(#grad)");
  });

  it("leaves an ordinary logo untouched", () => {
    // The common case, and the one a sanitiser most often ruins.
    const logo =
      '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M2 2h20v20H2z" fill="#5B45FF"/></svg>';
    expect(sanitizeSvg(logo)).toBe(logo);
  });

  it("strips a javascript: URL wherever it hides", () => {
    expect(sanitizeSvg('<svg><a href="javascript:alert(1)"><circle/></a></svg>').toLowerCase()).not.toContain(
      "javascript:",
    );
  });
});

/** A PNG header with the dimensions asked for. Enough for IHDR, and no more. */
function fakePng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set(
    [..."IHDR"].map((c) => c.charCodeAt(0)),
    12,
  );
  for (const [at, value] of [
    [16, width],
    [20, height],
  ] as const) {
    bytes.set([(value >> 24) & 255, (value >> 16) & 255, (value >> 8) & 255, value & 255], at);
  }
  return bytes;
}

describe("choosing which mark to use", () => {
  /**
   * Both of these were found by running the resolver against real sites, not
   * by reasoning about it. Stripe's homepage writes its logo URL with an
   * `&amp;` in the query string, and Vercel offers a 57-pixel icon before a
   * 256-pixel one.
   */
  it("decodes entities in a URL, because markup escapes them", () => {
    expect(decodeEntities("?w=180&amp;h=180")).toBe("?w=180&h=180");
    // Double-escaped, which a template that escapes twice produces.
    expect(decodeEntities("?a=1&amp;amp;b=2")).toBe("?a=1&b=2");
    expect(decodeEntities("&#38;")).toBe("&");
    expect(decodeEntities("&#x26;")).toBe("&");
    // An ordinary URL is untouched.
    expect(decodeEntities("https://a.example/b.png?w=1&h=2")).toBe("https://a.example/b.png?w=1&h=2");
  });

  it("reads the size an icon claims in its own filename", () => {
    expect(iconSize("apple-touch-icon-57x57.png")).toBe(57);
    expect(iconSize("/static/apple-touch-icon-180.png")).toBe(180);
    expect(iconSize("apple-touch-icon-256x256.png")).toBe(256);
    // Unsized is a 180 by convention, so it must outrank a declared 57.
    expect(iconSize("apple-touch-icon.png")).toBeGreaterThan(iconSize("apple-touch-icon-57x57.png"));
    // A cache-buster is not a size.
    expect(iconSize("/static/apple-touch-icon.png?v=2")).toBe(180);
  });
});

describe("whether an image is big enough to use", () => {
  it("reads a PNG's real dimensions", () => {
    expect(pngSize(fakePng(256, 256))).toEqual({ width: 256, height: 256 });
    expect(pngSize(fakePng(57, 57))).toEqual({ width: 57, height: 57 });
  });

  it("says nothing about a file that is not a PNG", () => {
    expect(pngSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(pngSize(new Uint8Array(40))).toBeNull();
  });

  it("refuses an icon too small for the frame", () => {
    expect(isLogoBigEnough(fakePng(57, 57), "image/png")).toBe(false);
    expect(isLogoBigEnough(fakePng(minLogoPixels, minLogoPixels), "image/png")).toBe(true);
    // Measured on the short side: a wide banner 20px tall is not a logo.
    expect(isLogoBigEnough(fakePng(512, 20), "image/png")).toBe(false);
  });

  it("judges a PNG by its pixels and not its weight", () => {
    // The case that made this worth doing properly. Vercel's mark is 256x256
    // in 745 bytes, because a two-colour logo compresses to almost nothing —
    // a byte-count heuristic throws away a perfectly good logo.
    const small = fakePng(256, 256);
    expect(small.length).toBeLessThan(2048);
    expect(isLogoBigEnough(small, "image/png")).toBe(true);
  });

  it("always accepts an SVG, which has no pixels to count", () => {
    expect(isLogoBigEnough(new Uint8Array(200), "image/svg+xml")).toBe(true);
  });

  it("falls back to a byte floor for formats it cannot measure", () => {
    // Crude, and honest about it: enough to catch a tracking pixel.
    expect(isLogoBigEnough(new Uint8Array(300), "image/webp")).toBe(false);
    expect(isLogoBigEnough(new Uint8Array(20_000), "image/webp")).toBe(true);
  });
});
