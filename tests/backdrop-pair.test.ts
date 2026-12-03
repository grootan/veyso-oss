import { describe, expect, it } from "vitest";
import { backdropPair } from "@veyso/core";

/**
 * Every pattern is drawn from two colours: one is the ground, the other is the
 * shape on it. Switching a solid backdrop to a pattern used to carry the one
 * colour into both, so all thirteen patterns rendered as the same flat
 * rectangle — the picker showed thirteen identical tiles and looked broken.
 */
describe("backdropPair", () => {
  it("never gives a pattern two colours it cannot tell apart", () => {
    for (const colour of ["#05070d", "#2563eb", "#ffffff", "#000000", "#7f7f7f"]) {
      const { from, to } = backdropPair(colour);
      expect(from).not.toBe(to);
    }
  });

  it("keeps the colour that was chosen as the ground", () => {
    expect(backdropPair("#2563eb").to).toBe("#2563eb");
  });

  it("lifts a dark colour, because a shadow on near-black is invisible", () => {
    const { from } = backdropPair("#05070d");
    expect(luminance(from)).toBeGreaterThan(luminance("#05070d"));
  });

  it("drops a light one, for the same reason in reverse", () => {
    const { from } = backdropPair("#eef1ff");
    expect(luminance(from)).toBeLessThan(luminance("#eef1ff"));
  });

  it("still answers for a colour it cannot read", () => {
    const { from, to } = backdropPair("rgba(12,18,32,0.9)");
    expect(from).not.toBe(to);
    expect(from).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("gives the same answer twice, so switching style is not a dice roll", () => {
    expect(backdropPair("#2563eb")).toEqual(backdropPair("#2563eb"));
  });
});

const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
};
