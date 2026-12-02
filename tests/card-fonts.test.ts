import { describe, expect, it } from "vitest";
import {
  bookendFonts,
  bookendTextDefaults,
  findBookendFont,
  nearestWeight,
  primaryFamily,
  textStyleSchema,
  uploadedFontStack,
} from "@veyso/core";
import { buildTimeline, defaultEnd, defaultHead } from "@veyso/timeline";
import { cardLineStyle, loadFontSpecs, timelineFontSpecs } from "@veyso/remotion";

/**
 * Cards were limited to five faces because the render container had Liberation
 * and DejaVu installed and nothing else. The library now ships with the app, so
 * these keep the two promises that swap depends on: a card written before it
 * still renders, and nothing is asked of the network while a frame is drawn.
 */
describe("the bundled font library", () => {
  it("offers a real choice rather than five substitutions", () => {
    expect(bookendFonts.length).toBeGreaterThanOrEqual(18);
    expect(new Set(bookendFonts.map((font) => font.id)).size).toBe(bookendFonts.length);
    expect(new Set(bookendFonts.map((font) => font.stack)).size).toBe(bookendFonts.length);
  });

  it("covers every category a title card needs", () => {
    const categories = new Set(bookendFonts.map((font) => font.category));
    expect([...categories].sort()).toEqual(["Display", "Mono", "Sans", "Serif"]);
  });

  it("names the bundled family first, so the fallback is only a fallback", () => {
    for (const font of bookendFonts) {
      expect(primaryFamily(font.stack)).toBe(font.family);
      // A stack that ended at the bundled name would render as nothing at all
      // in a browser that failed to load it.
      expect(font.stack.split(",").length).toBeGreaterThan(1);
    }
  });

  it("declares the weights the bundle actually carries, ascending", () => {
    for (const font of bookendFonts) {
      expect(font.weights.length).toBeGreaterThan(0);
      expect([...font.weights].sort((a, b) => a - b)).toEqual([...font.weights]);
      expect(font.weights).toContain(400);
    }
  });

  it("defaults cards to a face that is in the library", () => {
    expect(findBookendFont(bookendTextDefaults.title.fontFamily)).toBeDefined();
    expect(findBookendFont(bookendTextDefaults.subtitle.fontFamily)).toBeDefined();
  });
});

describe("primaryFamily", () => {
  it("unwraps a quoted family name", () => {
    expect(primaryFamily('"Playfair Display", Georgia, serif')).toBe("Playfair Display");
  });

  it("takes an unquoted one as it stands", () => {
    expect(primaryFamily("Inter, system-ui, sans-serif")).toBe("Inter");
  });

  it("survives a stack with nothing in it", () => {
    expect(primaryFamily("")).toBe("");
    expect(primaryFamily("   ")).toBe("");
  });
});

describe("nearestWeight", () => {
  it("uses the asked-for weight when the bundle has it", () => {
    expect(nearestWeight([400, 500, 700, 800], 800)).toBe(800);
  });

  it("falls to the closest one it does have rather than a synthesised fake", () => {
    expect(nearestWeight([400, 700], 800)).toBe(700);
    expect(nearestWeight([400, 700], 500)).toBe(400);
  });

  it("settles ties on the lighter face, which is the one that reads", () => {
    expect(nearestWeight([400, 700], 550)).toBe(400);
  });

  it("has an answer for a single-weight display face", () => {
    expect(nearestWeight([400], 800)).toBe(400);
  });
});

describe("cards written before the library existed", () => {
  const legacy = '"DejaVu Serif", Georgia, "Book Antiqua", serif';

  it("still parse, because the stored shape did not change", () => {
    expect(textStyleSchema.parse({ fontFamily: legacy }).fontFamily).toBe(legacy);
  });

  it("are simply not in the library, and nothing pretends otherwise", () => {
    expect(findBookendFont(legacy)).toBeUndefined();
  });
});

const timeline = () =>
  buildTimeline({
    projectName: "Fonts",
    body: { assetKey: "body.mp4", duration: 10 },
    head: defaultHead("A title"),
    end: defaultEnd(),
  }).timeline;

describe("timelineFontSpecs", () => {
  it("asks for every face the timeline will actually draw", () => {
    const specs = timelineFontSpecs(timeline());
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) expect(spec).toMatch(/^(italic )?\d+ \d+px ".+"$/);
  });

  it("asks for each face once, however many lines use it", () => {
    expect(new Set(timelineFontSpecs(timeline())).size).toBe(timelineFontSpecs(timeline()).length);
  });

  it("asks for the weight the card is set in", () => {
    const specs = timelineFontSpecs(timeline());
    const family = primaryFamily(bookendTextDefaults.title.fontFamily);
    const bold = bookendTextDefaults.title.weights.bold;
    expect(specs).toContain(`${bold} 100px "${family}"`);
  });

  it("asks for the italic cut when the card is set in one", () => {
    const project = timeline();
    const head = project.sections.head;
    if (head?.content.kind !== "card") throw new Error("expected a card");
    head.content.elements[0].style = { italic: true };
    expect(timelineFontSpecs(project).some((spec) => spec.startsWith("italic "))).toBe(true);
  });

  it("asks a one-weight display face for the weight it has, not the one the card wants", () => {
    const display = bookendFonts.find((font) => font.weights.length === 1);
    if (!display) throw new Error("expected a single-weight face in the library");
    const project = timeline();
    const head = project.sections.head;
    if (head?.content.kind !== "card") throw new Error("expected a card");
    head.content.elements[0].style = { fontFamily: display.stack, bold: true };

    const specs = timelineFontSpecs(project);
    expect(specs).toContain(`400 100px "${display.family}"`);
    expect(specs.some((spec) => spec.includes(`800 100px "${display.family}"`))).toBe(false);
  });

  it("costs nothing for a bookend that is switched off", () => {
    const project = timeline();
    const end = project.sections.end;
    if (end?.content.kind !== "card") throw new Error("expected a card");
    end.content.elements[0].style = { fontFamily: '"Anton", Inter, "Liberation Sans", Arial, sans-serif' };
    const withEnd = timelineFontSpecs(project);

    end.enabled = false;
    expect(timelineFontSpecs(project).length).toBeLessThan(withEnd.length);
  });
});

describe("loadFontSpecs", () => {
  const fontSet = (load: (spec: string) => Promise<unknown>) => ({ load, ready: Promise.resolve() });

  it("waits for the faces before letting the frame be drawn", async () => {
    const asked: string[] = [];
    await loadFontSpecs(
      fontSet(async (spec) => asked.push(spec)),
      ['700 88px "Inter"'],
    );
    expect(asked).toEqual(['700 88px "Inter"']);
  });

  it("carries on when a face refuses to load, rather than failing the render", async () => {
    await expect(
      loadFontSpecs(
        fontSet(() => Promise.reject(new Error("no such font"))),
        ['400 40px "Nope"'],
      ),
    ).resolves.toBeUndefined();
  });

  it("gives up after the timeout instead of hanging the render forever", async () => {
    await expect(
      loadFontSpecs(
        fontSet(() => new Promise(() => {})),
        ['400 40px "Slow"'],
        20,
      ),
    ).resolves.toBeUndefined();
  });

  it("does nothing at all where there is no font set to ask", async () => {
    await expect(loadFontSpecs(undefined, ['400 40px "Inter"'])).resolves.toBeUndefined();
  });
});

describe("cardLineStyle", () => {
  it("uses the weight the card asks for when the face carries it", () => {
    expect(cardLineStyle("title", { fontFamily: bookendFonts[0].stack, bold: true }).fontWeight).toBe(
      bookendTextDefaults.title.weights.bold,
    );
  });

  it("drops to the heaviest real weight rather than a synthesised bold", () => {
    const display = bookendFonts.find((font) => font.weights.length === 1)!;
    expect(cardLineStyle("title", { fontFamily: display.stack, bold: true }).fontWeight).toBe(400);
  });

  it("leaves a stack from before the library alone", () => {
    const legacy = '"DejaVu Serif", Georgia, serif';
    const style = cardLineStyle("title", { fontFamily: legacy, bold: true });
    expect(style.fontFamily).toBe(legacy);
    expect(style.fontWeight).toBe(bookendTextDefaults.title.weights.bold);
  });

  it("still renders a card that set nothing at all", () => {
    const style = cardLineStyle("subtitle", undefined);
    expect(style.fontFamily).toBe(bookendTextDefaults.subtitle.fontFamily);
    expect(style.fontWeight).toBe(bookendTextDefaults.subtitle.weights.normal);
  });
});

describe("a font someone uploaded", () => {
  it("becomes a stack the picker and the renderer both understand", () => {
    const stack = uploadedFontStack("Ezto Sans");
    expect(primaryFamily(stack)).toBe("Ezto Sans");
    // The bundled fallbacks stay behind it: an asset that fails to load must
    // still leave words on the card.
    expect(stack.split(",").length).toBeGreaterThan(1);
  });

  it("keeps a family name that a CSS stack can carry", () => {
    expect(primaryFamily(uploadedFontStack('Weird"Name.woff2'))).not.toContain('"');
    expect(primaryFamily(uploadedFontStack("  spaced  "))).toBe("spaced");
  });

  it("falls back to something nameable when the filename says nothing", () => {
    expect(primaryFamily(uploadedFontStack(""))).not.toBe("");
  });

  it("is preloaded like any other face when a card uses it", () => {
    const project = timeline();
    project.fonts = [{ family: "Ezto Sans", assetKey: "font/ezto.woff2" }];
    const head = project.sections.head;
    if (head?.content.kind !== "card") throw new Error("expected a card");
    head.content.elements[0].style = { fontFamily: uploadedFontStack("Ezto Sans") };
    expect(timelineFontSpecs(project).some((spec) => spec.includes('"Ezto Sans"'))).toBe(true);
  });

  it("is carried on the timeline, because the renderer is given nothing else", () => {
    const project = timeline();
    expect(project.fonts).toEqual([]);
  });
});
