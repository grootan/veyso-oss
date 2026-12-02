import { describe, expect, it } from "vitest";
import { cardEntrance } from "@veyso/remotion";

/**
 * Every export used to open on an empty rectangle. One expression drove both
 * the movement and the opacity, so the title faded up from nothing — and frame
 * zero, which is the frame every player shows as the thumbnail, was blank.
 *
 * The rule these keep is simple: the first frame of a card is the card.
 */
const FPS = 60;

describe("cardEntrance", () => {
  it("is fully opaque on the very first frame", () => {
    expect(cardEntrance(0, FPS, "settle").opacity).toBe(1);
  });

  it("moves rather than appears", () => {
    // The entrance is still an entrance; it just does not cost the frame it
    // starts on.
    expect(cardEntrance(0, FPS, "settle").offsetY).toBeGreaterThan(0);
    expect(cardEntrance(FPS, FPS, "settle").offsetY).toBeCloseTo(0, 3);
  });

  it("gets on with it — there is nothing left to delay the whole card", () => {
    // A `hold` used to sit beside this. Measured, it froze a settling card
    // mid-entrance for its whole length and pushed a fading card's blank window
    // later by exactly its own duration, lengthening the gap it existed to
    // close. Staggering is a per-element delay now.
    expect(cardEntrance(0, FPS, "settle").offsetY).toBeGreaterThan(0);
    expect(cardEntrance(30, FPS, "settle").offsetY).toBeLessThan(cardEntrance(0, FPS, "settle").offsetY);
    expect(cardEntrance(FPS, FPS, "settle").offsetY).toBeCloseTo(0, 3);
  });

  it("is completely still when there is no entrance at all", () => {
    expect(cardEntrance(0, FPS, "none")).toEqual({ opacity: 1, offsetY: 0 });
    expect(cardEntrance(999, FPS, "none")).toEqual({ opacity: 1, offsetY: 0 });
  });

  it("fades from nothing only when a fade was chosen", () => {
    // The one entrance that costs the first frame, which is why it is not the
    // default and why the panel says so.
    expect(cardEntrance(0, FPS, "fade").opacity).toBe(0);
    expect(cardEntrance(FPS, FPS, "fade").opacity).toBeCloseTo(1, 2);
  });

  it("never moves and fades at once", () => {
    // Two things animating how a card appears is what made the old pair of
    // sliders unreadable: raise both and the fade decided everything.
    const fading = cardEntrance(10, FPS, "fade");
    expect(fading.offsetY).toBe(0);

    const settling = cardEntrance(10, FPS, "settle");
    expect(settling.opacity).toBe(1);
  });
});
