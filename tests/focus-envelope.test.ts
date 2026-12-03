import { describe, expect, it } from "vitest";
import { activeFocusEffects } from "@veyso/remotion";
import type { FocusEffect } from "@veyso/core";

/**
 * How an effect arrives and leaves.
 *
 * The envelope used to be a fixed 30% of the effect's own length, which made a
 * short effect snap in and a long one drift, and gave nobody a way to change
 * either. It is two durations in seconds now, so "ease in over half a second"
 * means the same thing whatever the effect is.
 */
const FPS = 60;

const effect = (over: Partial<FocusEffect> = {}): FocusEffect => ({
  id: "f1",
  mode: "zoom",
  start: 0,
  duration: 4,
  target: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 },
  zoom: 1.35,
  dim: 0,
  cursor: false,
  easeIn: 0.5,
  easeOut: 0.5,
  easing: "ease-in-out",
  click: false,
  ...over,
});

const amountAt = (seconds: number, over: Partial<FocusEffect> = {}) =>
  activeFocusEffects([effect(over)], FPS, Math.round(seconds * FPS))[0]?.amount ?? null;

describe("the focus envelope", () => {
  it("starts at nothing and reaches full strength when the ease-in is over", () => {
    expect(amountAt(0)).toBeCloseTo(0, 2);
    expect(amountAt(0.5)).toBeCloseTo(1, 2);
  });

  it("holds at full strength between the two ramps", () => {
    expect(amountAt(1.5)).toBeCloseTo(1, 2);
    expect(amountAt(3)).toBeCloseTo(1, 2);
  });

  it("returns to nothing by the time it ends", () => {
    expect(amountAt(3.5)).toBeCloseTo(1, 2);
    expect(amountAt(3.99)).toBeLessThan(0.1);
  });

  it("eases rather than ramping in a straight line", () => {
    // Halfway through a cubic ease-in-out is 0.5; a linear ramp would also be
    // 0.5, so the quarter point is what tells them apart.
    const quarter = amountAt(0.125) ?? 1;
    expect(quarter).toBeLessThan(0.2);
  });

  it("takes the ease from the effect, not from its length", () => {
    // The same half-second ramp on a much longer effect.
    expect(amountAt(0.5, { duration: 20 })).toBeCloseTo(1, 2);
  });

  it("shares the time fairly when the ramps do not fit", () => {
    // A one-second effect asked for two seconds of ease at each end.
    const short = { duration: 1, easeIn: 2, easeOut: 2 };
    expect(amountAt(0, short)).toBeCloseTo(0, 2);
    expect(amountAt(0.5, short)).toBeGreaterThan(0.8);
    expect(amountAt(0.99, short)).toBeLessThan(0.2);
  });

  it("can be turned off for a hard cut", () => {
    expect(amountAt(0.01, { easeIn: 0, easeOut: 0 })).toBeCloseTo(1, 2);
  });
});
