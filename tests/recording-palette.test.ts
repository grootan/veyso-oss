import { describe, expect, it } from "vitest";

import { paletteChroma, paletteForColours, palettes, liveliest } from "@veyso/core";

/** A screen recording's real makeup: mostly interface, a little accent. */
const chrome = (count: number) => Array.from({ length: count }, () => "#f7f8fa");
const accent = (colour: string, count: number) => Array.from({ length: count }, () => colour);

describe("paletteForColours", () => {
  it("matches the accent, not the interface it is buried in", () => {
    // 4 coloured pixels in 100 — barely above the floor, which is the point:
    // an app's accent occupies a tiny fraction of any screenshot of it.
    const picked = paletteForColours([...chrome(96), ...accent("#1a56db", 4)]);
    const lead = liveliest(picked.colours);

    expect(picked.family).toBe("Blue");
    expect(paletteChroma(lead)).toBeGreaterThan(0.18);
  });

  it("reads a green product as green and a red one as red", () => {
    expect(paletteForColours([...chrome(90), ...accent("#0f9d58", 10)]).family).toBe("Green");
    expect(paletteForColours([...chrome(90), ...accent("#b3261e", 10)]).family).toBe("Red");
  });

  it("falls back to neutral when the recording has no colour to speak of", () => {
    // A terminal, a plain document, a greyscale mock: nothing to be "about".
    expect(paletteForColours(chrome(100)).family).toBe("Neutral");
    expect(paletteForColours([]).family).toBe("Neutral");
  });

  it("does not let a single splash outvote the accent", () => {
    // One orange pixel against a wall of blue must not turn the backdrop warm.
    const picked = paletteForColours([...chrome(80), ...accent("#1a56db", 19), "#ff6900"]);
    expect(picked.family).toBe("Blue");
  });

  it("averages hue on the circle, so reds either side of 0° stay red", () => {
    // A plain mean of 350° and 10° is 180° — cyan, the opposite of both.
    const picked = paletteForColours([...chrome(80), ...accent("#db1a4a", 10), ...accent("#db3a1a", 10)]);
    expect(["Red", "Blush", "Warm"]).toContain(picked.family);
  });

  it("is deterministic — the same recording always gets the same backdrop", () => {
    const samples = [...chrome(90), ...accent("#7c3aed", 10)];
    const first = paletteForColours(samples);
    expect(paletteForColours([...samples]).id).toBe(first.id);
    // Order of sampling must not matter either; frames arrive in whatever
    // order ffmpeg emits them.
    expect(paletteForColours([...samples].reverse()).id).toBe(first.id);
  });

  it("only ever returns a palette that exists", () => {
    const picked = paletteForColours([...chrome(50), ...accent("#0891b2", 50)]);
    expect(palettes.some((palette) => palette.id === picked.id)).toBe(true);
  });
});
