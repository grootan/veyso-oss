import { describe, expect, it } from "vitest";
import { focusEffectSchema, focusModes } from "@veyso/core";

/**
 * Several of the old modes were the same effect with a setting changed, which
 * made you choose between things you could not tell apart and hid the setting
 * that actually differed. Four modes now, with `dim` and `cursor` as fields.
 *
 * Everything already stored has to keep rendering exactly as it does, so the
 * old names migrate on read rather than being rejected.
 */
const base = {
  id: "focus-1",
  start: 10,
  duration: 2,
  target: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 },
  zoom: 1.35,
};

describe("focusModes", () => {
  it("offers one way to do each thing, with the near-duplicates gone", () => {
    expect([...focusModes]).toEqual(["zoom", "highlight", "callout", "cursor", "blur"]);
  });

  it("still refuses the three that were folded away", () => {
    // The point of the list is that it holds no two entries doing the same job.
    // `spotlight` was a dimmed highlight, `zoom-cursor` a zoom with the pointer
    // on, and `none` was never a mode at all — each is read as what it meant
    // rather than offered again.
    for (const retired of ["spotlight", "zoom-cursor", "none"]) {
      expect([...focusModes]).not.toContain(retired);
    }
  });
});

describe("reading an effect stored under an old mode", () => {
  it("turns spotlight into a highlight with its surroundings dimmed", () => {
    const parsed = focusEffectSchema.parse({ ...base, mode: "spotlight" });

    expect(parsed.mode).toBe("highlight");
    // The exact strength the renderer already draws, so nothing looks different.
    expect(parsed.dim).toBeCloseTo(0.62, 2);
  });

  it("turns zoom-cursor into a zoom that moves the cursor", () => {
    const parsed = focusEffectSchema.parse({ ...base, mode: "zoom-cursor" });

    expect(parsed.mode).toBe("zoom");
    expect(parsed.cursor).toBe(true);
  });

  it("leaves a dim that was already set alone", () => {
    const parsed = focusEffectSchema.parse({ ...base, mode: "spotlight", dim: 0.3 });

    expect(parsed.dim).toBeCloseTo(0.3, 2);
  });
});

describe("a new effect", () => {
  it("dims nothing and moves no cursor unless asked", () => {
    const parsed = focusEffectSchema.parse({ ...base, mode: "highlight" });

    expect(parsed.dim).toBe(0);
    expect(parsed.cursor).toBe(false);
  });

  it("may have no target yet, because it has not been aimed", () => {
    const parsed = focusEffectSchema.parse({ ...base, target: undefined, mode: "zoom" });

    expect(parsed.target).toBeUndefined();
  });

  it("still refuses a callout with nothing to say", () => {
    expect(focusEffectSchema.safeParse({ ...base, mode: "callout" }).success).toBe(false);
  });
});
