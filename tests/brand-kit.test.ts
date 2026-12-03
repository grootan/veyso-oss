import { describe, expect, it } from "vitest";
import {
  applyBrandToCard,
  bookendFonts,
  brandBackground,
  brandFontStack,
  brandKitSchema,
  brandReadability,
  cardContent,
  defaultBrandKit,
  newCardShape,
} from "@veyso/core";

const kit = (patch: Record<string, unknown> = {}) => brandKitSchema.parse(patch);

/**
 * One set of choices every new video starts from. It is only worth having if it
 * reaches the video, so these hold the two ends: what a blank kit means, and
 * what the kit turns into when a card is built from it.
 */
describe("a brand kit with nothing in it", () => {
  it("is still a complete set of choices", () => {
    expect(kit()).toEqual(defaultBrandKit);
  });

  it("names fonts the application actually has", () => {
    for (const family of [kit().titleFont, kit().bodyFont]) {
      expect(bookendFonts.some((font) => font.family === family)).toBe(true);
    }
  });
});

describe("brandFontStack", () => {
  it("gives the real stack for a family in the library", () => {
    const stack = brandFontStack("Playfair Display");
    expect(stack).toBe(bookendFonts.find((font) => font.family === "Playfair Display")!.stack);
  });

  it("falls back rather than naming a face nobody has", () => {
    // A kit could carry a family from a website we read, or from an older
    // release. Passing it through would render as whatever the machine had and
    // look like the brand had been ignored.
    const stack = brandFontStack("Helvetica Neue LT Pro");
    expect(bookendFonts.some((font) => font.stack === stack)).toBe(true);
  });
});

describe("brandBackground", () => {
  it("is a background the renderer already understands", () => {
    expect(brandBackground(kit({ colors: { background: "#101828" } }))).toEqual({
      kind: "color",
      color: "#101828",
    });
  });
});

describe("brandReadability", () => {
  it("passes a normal pairing", () => {
    expect(brandReadability("#f8fafc", "#0b1020").readable).toBe(true);
  });

  it("catches text the same colour as what it sits on", () => {
    // Someone will paste two hexes from a palette and not look. A title that
    // cannot be read is a worse failure than a title in the wrong font.
    expect(brandReadability("#ffffff", "#ffffff").readable).toBe(false);
    expect(brandReadability("#0b1020", "#101828").readable).toBe(false);
  });

  it("reports the ratio, so the panel can say how far off it is", () => {
    expect(brandReadability("#ffffff", "#000000").ratio).toBeCloseTo(21, 0);
    expect(brandReadability("#ffffff", "#ffffff").ratio).toBeCloseTo(1, 2);
  });

  it("does not guess at a colour it cannot read", () => {
    expect(brandReadability("rgba(0,0,0,.5)", "#fff").readable).toBe(true);
  });
});

describe("applyBrandToCard", () => {
  const card = () => cardContent("A title", "and a subtitle");

  it("sets each line in the face its role calls for", () => {
    const branded = applyBrandToCard(card(), kit({ titleFont: "Playfair Display", bodyFont: "JetBrains Mono" }));
    const [title, subtitle] = branded.elements;
    if (title.kind !== "text" || subtitle.kind !== "text") throw new Error("expected text");
    expect(title.style?.fontFamily).toBe(brandFontStack("Playfair Display"));
    expect(subtitle.style?.fontFamily).toBe(brandFontStack("JetBrains Mono"));
  });

  it("colours the words, and leaves the words alone", () => {
    const branded = applyBrandToCard(card(), kit({ colors: { text: "#ffeedd" } }));
    for (const element of branded.elements) {
      if (element.kind !== "text") continue;
      expect(element.style?.color).toBe("#ffeedd");
    }
    expect(branded.elements.map((e) => (e.kind === "text" ? e.text : ""))).toEqual(["A title", "and a subtitle"]);
  });

  it("keeps the placement and motion the card already had", () => {
    const plain = card();
    const branded = applyBrandToCard(plain, kit());
    expect(branded.elements[0].anchor).toBe(plain.elements[0].anchor);
    expect(branded.elements[0].motion).toEqual(plain.elements[0].motion);
  });

  it("leaves anything that is not words untouched", () => {
    const withShape = { ...card(), elements: [...card().elements, newCardShape("rect")] };
    const branded = applyBrandToCard(withShape, kit({ colors: { text: "#ffeedd" } }));
    const shape = branded.elements[2];
    expect(shape.kind).toBe("shape");
    if (shape.kind === "shape") expect(shape.fill).toBe("#38bdf8");
  });
});
