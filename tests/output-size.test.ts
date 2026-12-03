import { describe, expect, it } from "vitest";
import { outputSize } from "@veyso/core";
import { buildTimeline } from "@veyso/timeline";

/**
 * Rendering a timeline at a size other than its own.
 *
 * Two mistakes are possible here and they look completely different.
 *
 * The first is ignoring the request, which is what the browser renderer did:
 * `computeLayout` takes a frame rate and reads width and height off the
 * timeline, so a 4K export made in a tab came out 1080p with nobody noticing
 * until somebody checked the file.
 *
 * The second is honouring it by widening the viewport. The composition is
 * authored in a fixed 1920-wide space and its font sizes, corner radii and
 * shadow offsets are plain pixel values, so that produces a 4K file containing
 * a 1080p layout on a larger sheet — a title that filled the frame now takes
 * up half of it. The answer is a higher device pixel ratio, which scales the
 * geometry with the canvas.
 */
const { timeline } = buildTimeline({ body: { assetKey: "source/a.mp4", duration: 20 } });

describe("exporting at the timeline's own size", () => {
  it("asks for no scaling at all", () => {
    expect(outputSize(timeline, { width: 1920, height: 1080 })).toMatchObject({
      compositionWidth: 1920,
      compositionHeight: 1080,
      scale: 1,
      width: 1920,
      height: 1080,
    });
  });

  it("does the same when nothing is asked for", () => {
    expect(outputSize(timeline)).toMatchObject({ scale: 1, width: 1920, height: 1080 });
  });
});

describe("exporting larger", () => {
  it("keeps the composition at 1920 and doubles the pixel ratio for 4K", () => {
    // The bug this file exists for: the composition must NOT be mounted at
    // 3840, or every pixel-valued size in it stays at its 1080p value.
    expect(outputSize(timeline, { width: 3840, height: 2160 })).toMatchObject({
      compositionWidth: 1920,
      compositionHeight: 1080,
      scale: 2,
      width: 3840,
      height: 2160,
    });
  });

  it("reports the pixels that come out, not the composition size", () => {
    // What gets recorded against the export and shown to the customer. A 4K
    // render filed as 1080x1920 is the same bug wearing a different hat.
    const size = outputSize(timeline, { width: 3840, height: 2160 });
    expect([size.width, size.height]).toEqual([3840, 2160]);
  });
});

describe("exporting smaller", () => {
  it("scales down for 720p rather than shrinking the viewport", () => {
    const size = outputSize(timeline, { width: 1280, height: 720 });
    expect(size.compositionWidth).toBe(1920);
    expect(size.scale).toBeCloseTo(1280 / 1920, 10);
    expect([size.width, size.height]).toEqual([1280, 720]);
  });
});

describe("exporting a different shape", () => {
  it("changes the dimensions and accepts the reflow", () => {
    // A square cannot be a scaled 16:9, so there is nothing to scale. The
    // composition reflows, which is the only honest answer.
    expect(outputSize(timeline, { width: 1080, height: 1080 })).toMatchObject({
      compositionWidth: 1080,
      compositionHeight: 1080,
      scale: 1,
      width: 1080,
      height: 1080,
    });
  });

  it("draws the line at a whole pixel", () => {
    // 2560x1440 is 16:9 exactly, so it scales.
    expect(outputSize(timeline, { width: 2560, height: 1440 })).toMatchObject({
      compositionWidth: 1920,
      scale: 2560 / 1920,
    });

    // 2560x1441 is not, and scaling cannot produce that height — it would
    // hand back 1440 and quietly ignore the pixel that was asked for. So it
    // reshapes, and the output is exactly what was requested.
    expect(outputSize(timeline, { width: 2560, height: 1441 })).toMatchObject({
      compositionWidth: 2560,
      compositionHeight: 1441,
      scale: 1,
    });
  });

  it("gives back exactly the size asked for, whichever way it got there", () => {
    // The property that matters to a caller: `width`/`height` are the file's
    // dimensions, always, regardless of how the scaling was decided.
    for (const target of [
      { width: 1920, height: 1080 },
      { width: 3840, height: 2160 },
      { width: 1280, height: 720 },
      { width: 1080, height: 1080 },
      { width: 2560, height: 1441 },
    ]) {
      expect(outputSize(timeline, target)).toMatchObject(target);
    }
  });
});
