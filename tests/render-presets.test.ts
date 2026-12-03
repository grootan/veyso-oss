import { describe, expect, it } from "vitest";
import { aspectOf, aspectRatios } from "@veyso/core";
import { isSelectable, offeredPresets, presetsFor } from "../apps/web/src/render/presets.js";

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };

/**
 * Which export sizes get offered, and which can be picked.
 *
 * 4K is shown and not selectable. A worker can render it; what it costs there
 * is the problem — no graphics hardware, every frame rasterised in software, a
 * 95-second 1080p video taking 82 minutes, and four times the pixels on top.
 *
 * It used to be offered to whichever browser could encode it, which meant the
 * export screen showed a different list on two laptops of the same age and
 * never said why. "Coming soon" answers that in two words, and it is true:
 * parallel rendering on Lambda is what makes 4K an ordinary render.
 */
describe("the export sizes on offer", () => {
  it("shows every size, including the ones that cannot be picked yet", () => {
    // Hidden, 4K raised the same question with no way to ask it. The list is
    // the same on every machine now.
    expect(offeredPresets(WIDE).map(({ option }) => option.label)).toEqual([
      "1080p · 30fps",
      "1080p · 60fps",
      "720p · 30fps",
      "4K · 30fps",
      "4K · 60fps",
    ]);
  });

  it("lets 1080p and 720p be picked", () => {
    for (const option of presetsFor(WIDE).filter((one) => one.width < 3840)) {
      expect(isSelectable(option), option.label).toBe(true);
    }
  });

  it("does not let 4K be picked", () => {
    const uhd = presetsFor(WIDE).filter((one) => one.width === 3840);
    expect(uhd).toHaveLength(2);
    for (const option of uhd) expect(isSelectable(option), option.label).toBe(false);
  });

  it("marks exactly the 4K entries as coming soon", () => {
    // The flag disables a button and rewrites its caption. Carried wrongly, it
    // would take away a size that works.
    for (const option of presetsFor(WIDE)) {
      expect(option.comingSoon, option.label).toBe(option.width === 3840);
    }
  });

  it("keeps each preset's place in the full list", () => {
    // The selection is an index into PRESETS. Nothing filters the list any
    // more, but the pairing is what makes that safe to change back.
    for (const { option, index } of offeredPresets(WIDE)) {
      expect(presetsFor(WIDE)[index]).toEqual(option);
    }
  });

  it("never lets the default land on a preset nobody can pick", () => {
    // The starting selection is the first entry matching the timeline's frame
    // rate. Both 30 and 60 must be answered by something selectable, or a
    // project opens pre-set to a size whose button is disabled — and the
    // export button with it.
    for (const fps of [30, 60]) {
      const first = presetsFor(WIDE).findIndex((option) => option.fps === fps);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(isSelectable(presetsFor(WIDE)[first]), `default for ${fps}fps`).toBe(true);
    }
  });
});

/**
 * Where a selectable preset may be rendered.
 *
 * Both destinations, for all of them. That is the simplification disabling 4K
 * bought: the export dialog used to carry a branch for a preset only a browser
 * could make, and with 4K unpickable no such preset can reach it.
 */
describe("where a preset may be rendered", () => {
  it("allows the server for every size that can be picked", () => {
    for (const option of presetsFor(WIDE).filter(isSelectable)) {
      expect(option.width, option.label).toBeLessThan(3840);
    }
  });
});

/**
 * The sizes follow the project's shape.
 *
 * The list used to be three fixed 16:9 sizes, which was right while every
 * project was 16:9. Rendering a 9:16 timeline at 1920×1080 does not letterbox
 * it — every card element is a fraction of the frame, so the whole card is
 * re-laid out for a shape nobody composed it in.
 */
describe("the shape the sizes come in", () => {
  it("offers a vertical project vertical sizes", () => {
    for (const { option } of offeredPresets(TALL)) {
      expect(option.width, option.label).toBeLessThan(option.height);
    }
  });

  it("keeps the project's exact ratio, not something near it", () => {
    for (const shape of aspectRatios) {
      const wanted = shape.width / shape.height;
      for (const { option } of offeredPresets(shape)) {
        if (option.comingSoon) continue;
        expect(Math.abs(option.width / option.height - wanted), `${shape.key} → ${option.label}`).toBeLessThan(0.02);
      }
    }
  });

  it("gives every size even dimensions, which h264 requires", () => {
    for (const shape of aspectRatios) {
      for (const { option } of offeredPresets(shape)) {
        expect(option.width % 2, option.label).toBe(0);
        expect(option.height % 2, option.label).toBe(0);
      }
    }
  });

  it("offers 4K only on 16:9, where somebody might want a projector", () => {
    expect(presetsFor(TALL).some((one) => one.comingSoon)).toBe(false);
    expect(presetsFor(WIDE).filter((one) => one.comingSoon)).toHaveLength(2);
  });

  it("answers both frame rates for every shape, so the default can always land", () => {
    // The starting selection is the first entry matching the timeline's fps.
    // A shape that offered only 30 would open pre-set to nothing.
    for (const shape of aspectRatios) {
      for (const fps of [30, 60] as const) {
        const first = presetsFor(shape).find((option) => option.fps === fps && isSelectable(option));
        expect(first, `${shape.key} at ${fps}fps`).toBeDefined();
      }
    }
  });
});

/**
 * Which shape a timeline is.
 *
 * By ratio rather than by exact dimensions, so a project rendered at 1280×720
 * is still 16:9. Null is a real answer: a timeline can carry any size the
 * schema allows, and claiming it is 1:1 because that is nearest would light
 * the wrong tile and then act on it.
 */
describe("recognising a shape", () => {
  it("names the four it knows, at any resolution", () => {
    for (const shape of aspectRatios) {
      expect(aspectOf(shape), shape.key).toBe(shape.key);
      // Half size, same shape.
      const half = { width: Math.round(shape.width / 2), height: Math.round(shape.height / 2) };
      expect(aspectOf(half), `${shape.key} halved`).toBe(shape.key);
    }
  });

  it("says nothing rather than guessing at a shape it does not know", () => {
    // 21:9, which nothing here offers. Answering "16:9, near enough" would
    // light a tile the project is not, and picking it would silently reshape.
    expect(aspectOf({ width: 2560, height: 1080 })).toBeNull();
  });
});
