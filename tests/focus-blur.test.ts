import { describe, expect, it } from "vitest";
import { focusEffectSchema, focusModes } from "@veyso/core";
import { blurRadius, overlayIsVisible } from "@veyso/remotion";

const effect = (patch: Record<string, unknown> = {}) =>
  focusEffectSchema.parse({ id: "f1", mode: "blur", start: 0, duration: 4, ...patch });

/**
 * A blur over a region is how a recording of a real dashboard gets shown to
 * people who should not see what is on it — a customer's name, an email
 * address, a key. That makes it unlike every other effect here: the others are
 * emphasis, and a soft edge on emphasis is taste. A soft edge on this is a leak.
 */
describe("blur", () => {
  it("is one of the things an effect can be", () => {
    expect(focusModes).toContain("blur");
  });

  it("arrives at full strength on its first frame", () => {
    // Every other effect eases in. This one must not: a blur that ramps up from
    // nothing shows the thing it exists to hide, in the open, for half a second
    // — and on a frame someone can pause.
    const radius = 20;
    expect(blurRadius(radius, 0)).toBe(radius);
    expect(blurRadius(radius, 0.01)).toBe(radius);
    expect(blurRadius(radius, 0.5)).toBe(radius);
    expect(blurRadius(radius, 1)).toBe(radius);
  });

  it("is drawn on the frame its envelope is still at zero", () => {
    // Every effect's envelope starts at zero, and the overlay skips drawing
    // there because a transparent outline is work for no pixels. A blur is not
    // fading in — it is covering something — and skipping it left exactly one
    // frame of the thing on screen. Rendered and measured: it did.
    expect(overlayIsVisible("blur", 0)).toBe(true);
    expect(overlayIsVisible("zoom", 0)).toBe(false);
    expect(overlayIsVisible("highlight", 0)).toBe(false);
  });

  it("is gone the moment the effect is over, and not before", () => {
    expect(blurRadius(20, -0.01)).toBe(0);
    expect(blurRadius(20, 1.01)).toBe(0);
  });

  it("refuses a radius too small to hide anything", () => {
    // A 1px blur on a 1920-wide frame is legible, and worse, it looks like the
    // job was done.
    expect(() => effect({ blur: 1 })).toThrow();
    expect(effect({ blur: 8 }).blur).toBe(8);
  });

  it("defaults to a radius that actually obscures", () => {
    expect(effect().blur).toBeGreaterThanOrEqual(12);
  });

  it("does not need a label, unlike a callout", () => {
    expect(() => effect()).not.toThrow();
  });

  it("leaves the other modes alone", () => {
    expect(effect({ mode: "zoom" }).mode).toBe("zoom");
    expect(effect({ mode: "highlight", dim: 0.5 }).dim).toBe(0.5);
  });
});
