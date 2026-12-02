import { describe, expect, it } from "vitest";
import {
  cardShadowPresets,
  cardShadowStyle,
  matchShadowPreset,
  newCardImage,
  newCardShape,
  newCardText,
  type CardElement,
  type CardShadow,
} from "@veyso/core";

/**
 * Shadows under the things you put on a card.
 *
 * Two things are worth pinning, and neither is "does it look nice".
 *
 * The first is that the right CSS property is chosen. Three kinds of element
 * have three silhouettes and only one of them is its own box, so a single
 * `box-shadow` everywhere would put a rectangle behind a transparent logo and
 * a rectangle around a diagonal line — both of which look deliberate rather
 * than broken, which is the worst way for a bug to look.
 *
 * The second is that nothing ever emits spread or inset. The browser exporter
 * re-implements CSS painting: its shadow parser reads offset, offset and blur,
 * discards the fourth value, and strips `inset` before parsing. A spread would
 * quietly come out small and an inset shadow would be drawn outside the
 * element — and rendering in a browser is the free path, so an effect that
 * only survives the worker is one that pushes a card onto the paid one.
 */

const lifted: CardShadow = { ...cardShadowPresets.lifted };

const withShadow = <T extends CardElement>(element: T, shadow: CardShadow = lifted): T => ({
  ...element,
  shadow,
});

describe("which property carries the shadow", () => {
  it("gives text a text-shadow, which follows the letterforms", () => {
    const style = cardShadowStyle(withShadow(newCardText("Ship faster")));
    expect(style.textShadow).toBeDefined();
    // A box-shadow here would draw a rectangle behind the words.
    expect(style.boxShadow).toBeUndefined();
    expect(style.filter).toBeUndefined();
  });

  it("gives a filled shape a box-shadow, which follows its radius", () => {
    for (const shape of ["rect", "ellipse"] as const) {
      const style = cardShadowStyle(withShadow(newCardShape(shape)));
      expect(style.boxShadow, shape).toBeDefined();
      expect(style.filter, shape).toBeUndefined();
    }
  });

  it("gives a line and an arrow a drop-shadow, because neither fills its box", () => {
    // A box-shadow around a diagonal stroke is a rectangle.
    for (const shape of ["line", "arrow"] as const) {
      const style = cardShadowStyle(withShadow(newCardShape(shape)));
      expect(style.filter, shape).toContain("drop-shadow(");
      expect(style.boxShadow, shape).toBeUndefined();
    }
  });

  it("decides an image by its fit, which is the case that matters", () => {
    // Cover fills the box, so the box is the silhouette.
    const cover = cardShadowStyle(withShadow({ ...newCardImage(), fit: "cover" as const }));
    expect(cover.boxShadow).toBeDefined();
    expect(cover.filter).toBeUndefined();

    // Contain does not. This is the one that would put a rectangle behind a
    // transparent PNG logo — the exact wrong answer, and a plausible one.
    const contain = cardShadowStyle(withShadow({ ...newCardImage(), fit: "contain" as const }));
    expect(contain.filter).toContain("drop-shadow(");
    expect(contain.boxShadow).toBeUndefined();
  });

  it("draws nothing at all when no shadow is set", () => {
    // Absent is what every card already made has, and it must stay absent
    // rather than becoming a default nobody asked for.
    expect(cardShadowStyle(newCardText("Plain"))).toEqual({});
    expect(cardShadowStyle(newCardShape("rect"))).toEqual({});
    expect(cardShadowStyle(newCardImage())).toEqual({});
  });
});

describe("what the CSS may contain", () => {
  /** Every property any element can emit, for every preset. */
  const everyValue = (): string[] => {
    const elements: CardElement[] = [
      newCardText("x"),
      newCardShape("rect"),
      newCardShape("line"),
      { ...newCardImage(), fit: "contain" as const },
      { ...newCardImage(), fit: "cover" as const },
    ];
    return Object.values(cardShadowPresets).flatMap((preset) =>
      elements.flatMap((element) => Object.values(cardShadowStyle({ ...element, shadow: { ...preset } }))),
    );
  };

  it("never emits a fourth length, which the exporter discards", () => {
    for (const value of everyValue()) {
      // Three lengths and a colour. A fourth is the spread, parsed and then
      // never read, so it would come out small in the browser and right on
      // the worker — a difference nobody would see until they compared.
      const lengths = value.replace(/rgba?\([^)]*\)/g, "").match(/-?\d+(\.\d+)?px/g) ?? [];
      expect(lengths.length, value).toBe(3);
    }
  });

  it("never emits inset, which the exporter strips and then draws outside", () => {
    for (const value of everyValue()) expect(value.toLowerCase(), value).not.toContain("inset");
  });

  it("states the colour as rgba, which every renderer agrees on", () => {
    // The exporter's colour matcher takes rgba(), hsla(), #rgb..#rrggbbaa or a
    // bare name. Opacity is a separate dial here, so it has to reach the CSS
    // somehow, and rgba() is the form with no ambiguity.
    for (const value of everyValue()) expect(value, value).toMatch(/rgba\(\d+, \d+, \d+, [\d.]+\)/);
  });
});

describe("the presets", () => {
  it("offers one with no blur, which is the graphic one", () => {
    // A hard offset reads as a deliberate mark rather than as depth, and it is
    // the only preset that survives being printed.
    expect(cardShadowPresets.edge.blur).toBe(0);
  });

  it("recognises its own presets, and nothing else", () => {
    for (const [name, preset] of Object.entries(cardShadowPresets)) {
      expect(matchShadowPreset({ ...preset })).toBe(name);
    }
    // A hand-tuned shadow is not a preset, and the panel must not claim it is.
    expect(matchShadowPreset({ ...cardShadowPresets.lifted, y: 11 })).toBeNull();
    expect(matchShadowPreset(undefined)).toBeNull();
  });
});
