import { describe, expect, it } from "vitest";
import { brandCandidates, brandFromCandidates, coloursIn, familiesIn, matchFont, nearestFont } from "@veyso/core";

/**
 * Reading a brand off a homepage.
 *
 * The whole thing is a guess, so what is worth pinning is not "does it get the
 * right answer" — there is no right answer — but the rules that stop it
 * producing something unusable: text that contrasts with its background, an
 * accent that is the brand colour rather than the most common grey, and a font
 * name we can actually render.
 */
const PAGE = `
<!doctype html>
<html>
<head>
  <title>Northwind — invoicing for builders</title>
  <meta property="og:site_name" content="Northwind">
  <meta name="theme-color" content="#0f766e">
  <meta property="og:image" content="/social/card.png">
  <link rel="apple-touch-icon" href="/icons/touch.png">
  <link rel="icon" href="/favicon.ico">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Work+Sans:wght@400;700&display=swap">
  <style>
    :root { --bg: #ffffff; --ink: #1f2933; }
    body { background: #ffffff; color: #1f2933; font-family: "Work Sans", sans-serif; }
    .panel { background: #ffffff; border: 1px solid #e4e7eb; }
    .card { background: #ffffff; }
    .cta { background: #0f766e; color: #fff; }
    .badge { background: rgb(234, 88, 12); }
    h1 { font-family: Archivo, sans-serif; }
  </style>
</head>
<body>
  <p>Invoice #ff0000 was paid — reference #abcdef.</p>
  <div style="background:#ffffff"></div>
</body>
</html>`;

describe("colours in a blob of CSS", () => {
  it("reads both notations, because one page uses both", () => {
    expect(coloursIn("color:#fff; background: rgb(255, 0, 0)")).toEqual(["#ffffff", "#ff0000"]);
  });

  it("expands the short form, which is the same colour written twice", () => {
    expect(coloursIn("#abc")).toEqual(["#aabbcc"]);
  });

  it("drops the alpha off an eight-digit hex, since a brand colour has none", () => {
    expect(coloursIn("#112233ff")).toEqual(["#112233"]);
  });
});

describe("what a homepage says about itself", () => {
  const found = brandCandidates(PAGE, "https://northwind.example/");

  it("takes the site's own name for itself over the page title", () => {
    // og:site_name is the name; <title> is the name plus a sales pitch.
    expect(found.name).toBe("Northwind");
  });

  it("prefers the touch icon to the favicon", () => {
    // Square, large, and meant to sit on a tile — which is closer to a logo
    // than a 16px favicon is.
    expect(found.logos[0]).toBe("https://northwind.example/icons/touch.png");
    expect(found.logos).toContain("https://northwind.example/favicon.ico");
  });

  it("resolves every logo against the page, not against our own host", () => {
    for (const logo of found.logos) expect(logo.startsWith("https://northwind.example/")).toBe(true);
  });

  it("keeps the colour the site nominated", () => {
    expect(found.declared).toBe("#0f766e");
  });

  it("ignores hex-shaped things in the prose", () => {
    // "#ff0000" and "#abcdef" are an invoice number and a reference in the body
    // copy. Scanning the whole document would make both brand colours.
    expect(found.colours).not.toContain("#ff0000");
    expect(found.colours).not.toContain("#abcdef");
  });

  it("finds a face named only in a Google Fonts URL", () => {
    // Which is how most sites load one, and the stylesheet itself is never
    // fetched — the name is in the href.
    expect(found.fonts).toContain("Work Sans");
  });
});

describe("candidates reduced to a kit", () => {
  const brand = brandFromCandidates(brandCandidates(PAGE, "https://northwind.example/"));

  it("takes the background from what the page is mostly made of", () => {
    expect(brand.colors.background).toBe("#ffffff");
  });

  it("chooses text that can be read on it", () => {
    // The rule that matters most: every other mistake here is merely wrong,
    // and this one produces a kit nobody can use.
    expect(brand.colors.text).toBe("#10151c");
  });

  it("uses the declared colour as the accent, not the most common one", () => {
    // Grey appears on every panel; the brand colour appears on the buttons.
    expect(brand.colors.accent).toBe("#0f766e");
  });

  it("finds a second accent that is visibly not the first", () => {
    expect(brand.colors.accentAlt).not.toBe(brand.colors.accent);
  });

  it("only names faces we can actually render", () => {
    for (const family of [brand.titleFont, brand.bodyFont]) {
      if (family) expect(matchFont(family)).toBe(family);
    }
  });

  it("picks a logo", () => {
    expect(brand.logo).toBe("https://northwind.example/icons/touch.png");
  });
});

describe("a page with nothing on it", () => {
  const brand = brandFromCandidates(brandCandidates("<html><body>hi</body></html>", "https://bare.example/"));

  it("still answers with a usable kit rather than failing", () => {
    // Somebody typed their domain and it happens to be a one-line page. The
    // form behind this needs four colours whatever the site gave us.
    expect(brand.colors.text).toMatch(/^#[0-9a-f]{6}$/);
    expect(brand.colors.background).toMatch(/^#[0-9a-f]{6}$/);
    expect(brand.colors.accent).toMatch(/^#[0-9a-f]{6}$/);
    expect(brand.logo).toBeNull();
    expect(brand.titleFont).toBeNull();
  });
});

describe("matching a font to one we ship", () => {
  it("matches exactly", () => {
    expect(matchFont("Work Sans")).toBe("Work Sans");
  });

  it("matches a site that uses a variant name", () => {
    expect(matchFont("Inter Tight")).toBe("Inter");
  });

  it("refuses a face we cannot render", () => {
    // Passing it through would render as whatever the machine happened to have
    // and look like the brand had simply been ignored.
    expect(matchFont("Helvetica Neue")).toBeNull();
    expect(matchFont("")).toBeNull();
  });
});

/**
 * Reading the typeface, which is the part that did not work.
 *
 * The first version found "49 typefaces" on one page and matched none of them,
 * because it counted every fallback in every stack and never resolved the
 * custom properties real sites indirect through. Each case below is a shape
 * taken off an actual homepage.
 */
describe("finding the typeface", () => {
  it("resolves the custom property a site indirects through", () => {
    // Vercel and Linear both declare `font-family: var(--font-sans)`, so the
    // declaration on its own reads as the literal text "var(--font-sans)".
    const css = `:root { --font-sans: "Work Sans", sans-serif; } body { font-family: var(--font-sans); }`;
    expect(familiesIn(css)).toContain("Work Sans");
  });

  it("does not substitute a variable that holds something else", () => {
    const css = `:root { --font-size: 14px; } body { font-family: var(--font-size); }`;
    // Better to find nothing than to call "14px" a typeface.
    expect(familiesIn(css)).toEqual([]);
  });

  it("throws away the fallbacks every stack ends in", () => {
    const css = `body { font-family: Manrope, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }`;
    // One typeface, not eight. Counting the tail is what produced "49
    // typefaces" from a page that uses two.
    expect(familiesIn(css)).toEqual(["Manrope"]);
  });

  it("believes @font-face over a preference", () => {
    // A site does not ship a font file it does not use, where a font-family
    // declaration lists fallbacks it hopes never to reach.
    const css = `
      body { font-family: Archivo, sans-serif; }
      @font-face { font-family: "Figtree"; src: url(/f.woff2); }
    `;
    expect(familiesIn(css)[0]).toBe("Figtree");
  });

  it("reads a face named only in a Google Fonts href", () => {
    expect(familiesIn("", ["https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;700"])).toEqual(["DM Sans"]);
  });
});

describe("choosing what to set it in", () => {
  const from = (fonts: string[]) => brandFromCandidates({ name: null, logos: [], colours: [], declared: null, fonts });

  it("never makes a monospace face the title", () => {
    // @font-face blocks routinely declare the code face first, which gave a
    // PostHog card a title set in Source Code Pro.
    const brand = from(["JetBrains Mono", "Work Sans"]);
    expect(brand.titleFont).toBe("Work Sans");
  });

  it("falls back to the nearest face we ship, by category", () => {
    // Georgia is a serif we do not have. A serif we do have is much closer to
    // that brand than the neutral sans we would otherwise default to.
    const brand = from(["Georgia"]);
    expect(brand.titleFont).toBe("Source Serif 4");
  });

  it("says what the site is really set in, and that we cannot render it", () => {
    const brand = from(["GeistSans"]);
    expect(brand.typeface).toEqual({ name: "GeistSans", rendered: false });
    // Substituting silently is how somebody wonders why their videos are not in
    // their font.
    expect(brand.titleFont).toBe("Inter");
  });

  it("marks a face we do ship as rendered", () => {
    expect(from(["Manrope"]).typeface).toEqual({ name: "Manrope", rendered: true });
  });

  it("sets the body in the title face unless the site really has a second", () => {
    // Mapping every incidental name to its category leader gave every site a
    // serif body it did not have.
    expect(from(["GeistSans", "Lyon Text"]).bodyFont).toBe("Inter");
    expect(from(["Archivo", "Lora"]).bodyFont).toBe("Lora");
  });

  it("answers nothing when a page named nothing", () => {
    const brand = from([]);
    expect(brand.titleFont).toBeNull();
    expect(brand.typeface).toBeNull();
  });
});

describe("the nearest face we ship", () => {
  it("keeps an exact match exactly", () => {
    expect(nearestFont("Space Grotesk")).toBe("Space Grotesk");
  });

  it("sends a mono to a mono and a serif to a serif", () => {
    expect(nearestFont("Source Code Pro")).toBe("JetBrains Mono");
    expect(nearestFont("Tiempos Text")).toBe("Source Serif 4");
  });

  it("sends anything else to a sans", () => {
    expect(nearestFont("Matter")).toBe("Inter");
  });
});

describe("the logo the page itself shows", () => {
  const base = "https://dashrendr.com/en/";

  it("is preferred to the social card, when it names the site", () => {
    const html = `<head><meta property="og:image" content="/og/og-image.png"><link rel="icon" href="/favicon.ico"></head>
      <body><a href="/"><img alt="dashrendr" src="/dashrendr-logo.png"></a>
      <img alt="Dashboard" src="/images/dashrendr-hero.png"></body>`;
    expect(brandCandidates(html, base).logos).toEqual([
      "https://dashrendr.com/dashrendr-logo.png",
      "https://dashrendr.com/og/og-image.png",
      "https://dashrendr.com/favicon.ico",
    ]);
  });

  it("is taken from the header or nav when it is called a logo there", () => {
    const html = `<header><img class="site-logo" src="/assets/mark.svg"></header><main><img src="/team.png"></main>`;
    expect(brandCandidates(html, base).logos[0]).toBe("https://dashrendr.com/assets/mark.svg");
  });

  it("is never a customer's logo from a trusted-by strip", () => {
    const html = `<main><img alt="Acme logo" src="/logos/acme-logo.png"><img alt="Globex" src="/logos/globex.png"></main>`;
    expect(brandCandidates(html, base).logos).toEqual([]);
  });
});
