import { describe, expect, it } from "vitest";
import { blurRegionStyle } from "@veyso/remotion";

/**
 * Where the two halves of a blurred region go.
 *
 * It used to be one div with `backdrop-filter`, which blurs whatever is behind
 * it. The browser's exporter re-implements CSS painting with Canvas 2D calls
 * and has no equivalent, so the blur was simply not drawn — a region somebody
 * blurred to hide a customer name exported legible, and nothing errored. The
 * whole project had to go to a worker to be exported at all, for a fee.
 *
 * It is the frame drawn a second time now, blurred and clipped, which is
 * `filter` rather than `backdrop-filter` — and `ctx.filter` is something
 * Canvas has natively. The cost of a copy is that it has to be aligned, and
 * that arithmetic is what this is about. Get it wrong and the region covers
 * the right area with the wrong pixels, which looks deliberate rather than
 * broken.
 */
describe("aligning a blurred region", () => {
  it("clips to exactly the rectangle it was given", () => {
    const { clip } = blurRegionStyle({ x: 0.25, y: 0.1, width: 0.5, height: 0.2 });
    expect(clip.left).toBe("25%");
    expect(clip.top).toBe("10%");
    expect(clip.width).toBe("50%");
    expect(clip.height).toBe("20%");
    // Without this the copy is not clipped at all and the whole frame blurs.
    expect(clip.overflow).toBe("hidden");
  });

  it("shifts the copy back by the region's own offset", () => {
    // A region at 25% that is 50% wide needs the copy moved back half its own
    // width, and drawn at twice the region's size.
    const { copy } = blurRegionStyle({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    expect(copy.left).toBe("-50%");
    expect(copy.top).toBe("-50%");
    expect(copy.width).toBe("200%");
    expect(copy.height).toBe("200%");
  });

  it("aligns a region in the far corner, where the offsets are largest", () => {
    const { copy } = blurRegionStyle({ x: 0.8, y: 0.8, width: 0.2, height: 0.2 });
    expect(copy.left).toBe("-400%");
    expect(copy.width).toBe("500%");
  });

  it("aligns a region at the origin, where the offset is none", () => {
    const { copy } = blurRegionStyle({ x: 0, y: 0, width: 0.25, height: 0.25 });
    expect(copy.left).toBe("0%");
    expect(copy.top).toBe("0%");
    expect(copy.width).toBe("400%");
  });

  it("leaves the copy exactly the frame when the region is the whole frame", () => {
    // The degenerate case, and the one that proves the maths rather than the
    // examples: no offset, no scaling.
    const { copy } = blurRegionStyle({ x: 0, y: 0, width: 1, height: 1 });
    expect(copy.left).toBe("0%");
    expect(copy.width).toBe("100%");
  });

  it("lands the copy exactly over the frame, whatever the region", () => {
    // The property the four numbers exist to produce, stated once.
    //
    // Percentages inside the clip box are fractions of the *region*, so a
    // `left` of -x/w is -x of the frame, and a `width` of 1/w is the whole of
    // it. Which means the copy's left edge sits at 0 and its right at 1 — the
    // frame, exactly where it was — for every region there is.
    for (const target of [
      { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      { x: 0.8, y: 0.1, width: 0.2, height: 0.3 },
      { x: 0, y: 0.5, width: 0.4, height: 0.5 },
      { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
    ]) {
      const { copy } = blurRegionStyle(target);
      const leftInRegions = Number.parseFloat(String(copy.left)) / 100;
      const widthInRegions = Number.parseFloat(String(copy.width)) / 100;

      // Back into frame coordinates.
      expect(target.x + leftInRegions * target.width).toBeCloseTo(0, 9);
      expect(widthInRegions * target.width).toBeCloseTo(1, 9);
    }
  });
});
