import { describe, expect, it } from "vitest";
import { dimClipPath } from "@veyso/remotion";

/**
 * The darkening around a highlight, as everything except one rectangle.
 *
 * It was `box-shadow: 0 0 0 9999px` — a spread so large it fills the frame
 * outwards from the hole, which is one element, one alpha, and no seams to
 * line up at fractional pixels. Four panels around the region would have
 * seams, and with a translucent dim you cannot overlap them to hide one
 * without double-darkening the overlap.
 *
 * The browser's exporter does not draw it, and not vaguely: `parse-shadow.ts`
 * reads `values[0]`, `values[1]` and `values[2]` — offset, offset, blur — and
 * never reads `values[3]`. The spread is parsed into an array and discarded,
 * so the shadow becomes zero-sized and paints nothing. The highlight ring
 * appeared and the darkening around it did not, silently, and the check that
 * caught it sent the whole project to a worker to be exported for a fee.
 *
 * `clip-path: path(evenodd, …)` it does draw — `ctx.clip(path2d, fillRule)`,
 * Canvas's own. Two subpaths, the box and the region, and `evenodd` makes the
 * second a hole. Same one element, same one alpha, same absence of seams.
 */
const box = { width: 1920, height: 1080 };

describe("the dim's clip path", () => {
  it("is an evenodd path, which is what makes the hole a hole", () => {
    // Without `evenodd` the two subpaths fill as one shape and the region is
    // darkened along with everything else — the exact opposite of the point.
    expect(dimClipPath(box, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 })).toMatch(/^path\(evenodd, "/);
  });

  it("covers the whole box", () => {
    // The first subpath. If it were the region's bounds instead, the dim would
    // stop at the edge of the thing it is meant to be dimming around.
    expect(dimClipPath(box, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 })).toContain("M0 0 H1920 V1080 H0 Z");
  });

  it("puts the hole exactly where the region is", () => {
    // 0.25 of 1920 is 480, and 0.5 of 1080 is 540. A hole in the wrong place
    // is worse than no hole: it darkens the thing being pointed at.
    const path = dimClipPath(box, { x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, 0);
    expect(path).toContain("M480 540");
    expect(path).toContain("H1440");
  });

  it("rounds the hole's corners to match the highlight outline", () => {
    // The ring is drawn with a 10px radius. A square hole behind a rounded
    // ring shows four bright corners.
    expect(dimClipPath(box, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 })).toContain("A10 10");
  });

  it("never lets the radius exceed half the region", () => {
    // Arcs larger than half the side cross over and the hole turns inside out
    // — which fills the region rather than clearing it.
    const tiny = dimClipPath(box, { x: 0.4, y: 0.4, width: 0.005, height: 0.005 }, 10);
    const radius = Number(/A([\d.]+) /.exec(tiny)?.[1]);
    // 0.005 of 1080 is 5.4px, so the radius can be at most 2.7.
    expect(radius).toBeLessThanOrEqual(2.7);
    expect(radius).toBeGreaterThan(0);
  });

  it("handles a region in the corner without going negative", () => {
    const path = dimClipPath(box, { x: 0, y: 0, width: 0.2, height: 0.2 }, 0);
    expect(path).not.toMatch(/-\d/);
  });

  it("draws the hole opposite to the box, which is what evenodd reads", () => {
    // The outer path runs left-to-right along the top. The hole's own top
    // edge runs the same way but the arcs sweep the other direction, so the
    // two windings disagree and the region is cleared rather than filled.
    const path = dimClipPath(box, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    expect(path).toContain("0 0 1");
  });

  it("keeps the numbers short enough to read", () => {
    // Three decimals is well under a pixel at 4K. Full float noise would make
    // a path nobody can diff.
    const path = dimClipPath({ width: 1000, height: 1000 }, { x: 1 / 3, y: 1 / 3, width: 1 / 3, height: 1 / 3 });
    expect(path).not.toMatch(/\d\.\d{4,}/);
  });
});
