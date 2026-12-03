import { describe, expect, it } from "vitest";
import { MIN_LABEL_SPACING, rulerMinWidth, rulerStep } from "../apps/web/src/editor/ruler.js";

describe("the timeline ruler", () => {
  it("makes a five-minute track wide enough to read every label", () => {
    // The report: 4:56.93 squeezed into a track a little under 900px wide,
    // labelled every 15 seconds, ran every label into the next.
    const duration = 296.93;
    const width = rulerMinWidth(duration);

    expect(width).toBeGreaterThan(880);
    expect((rulerStep(duration) / duration) * width).toBeGreaterThanOrEqual(MIN_LABEL_SPACING);
  });

  it("keeps the labels every 15 seconds, or every 5 on a short video", () => {
    expect(rulerStep(296.93)).toBe(15);
    expect(rulerStep(45)).toBe(5);
  });

  it("asks for less than a window on a short video, so it does not scroll", () => {
    expect(rulerMinWidth(45)).toBeLessThan(800);
  });

  it("asks for no width at all when there is nothing to show", () => {
    expect(rulerMinWidth(0)).toBe(0);
  });
});
