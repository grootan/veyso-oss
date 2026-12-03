import { describe, expect, it } from "vitest";
import {
  bookendContentSchema,
  cardMotionSchema,
  newCardImage,
  newCardShape,
  newCardText,
  type CardMotion,
} from "@veyso/core";
import { elementMotion } from "@veyso/remotion";

const FPS = 60;
const SECTION = 4 * FPS;

const motion = (patch: Partial<CardMotion>): CardMotion => cardMotionSchema.parse(patch);

/**
 * Motion on a card element repeats a trap the card's own entrance already fell
 * into: an effect that costs the first frame, silently, in the export only. The
 * rule these keep is the same one — an entry that moves is legible at frame
 * zero, and only the ones that genuinely cannot be are allowed to cost it.
 */
describe("elementMotion", () => {
  it("draws a rise at full opacity on the very first frame", () => {
    const at = elementMotion(0, FPS, SECTION, motion({ entry: { type: "rise", duration: 0.5 } }));
    expect(at.opacity).toBe(1);
    expect(at.offsetY).toBeGreaterThan(0);
  });

  it("still moves — an entrance that does nothing is not an entrance", () => {
    const settled = elementMotion(FPS, FPS, SECTION, motion({ entry: { type: "rise", duration: 0.5 } }));
    expect(settled.offsetY).toBeCloseTo(0, 3);
  });

  it("lets a fade cost the first frame, because a fade is nothing else", () => {
    expect(elementMotion(0, FPS, SECTION, motion({ entry: { type: "fade", duration: 0.5 } })).opacity).toBe(0);
  });

  it("hides an element until its delay has passed", () => {
    const delayed = motion({ delay: 1, entry: { type: "rise", duration: 0.5 } });
    expect(elementMotion(0, FPS, SECTION, delayed).opacity).toBe(0);
    expect(elementMotion(FPS - 1, FPS, SECTION, delayed).opacity).toBe(0);
    expect(elementMotion(FPS, FPS, SECTION, delayed).opacity).toBe(1);
  });

  it("staggers: a later delay is still arriving when an earlier one has landed", () => {
    const early = elementMotion(FPS, FPS, SECTION, motion({ delay: 0.2, entry: { type: "rise", duration: 0.5 } }));
    const late = elementMotion(FPS, FPS, SECTION, motion({ delay: 0.9, entry: { type: "rise", duration: 0.5 } }));
    expect(late.offsetY).toBeGreaterThan(early.offsetY);
  });

  it("holds perfectly still between arriving and leaving", () => {
    const held = motion({ entry: { type: "rise", duration: 0.4 }, exit: { type: "fade", duration: 0.4 } });
    expect(elementMotion(SECTION / 2, FPS, SECTION, held)).toEqual({ opacity: 1, offsetX: 0, offsetY: 0 });
  });

  it("is gone by the last frame when an exit was asked for", () => {
    const leaves = motion({ exit: { type: "fade", duration: 0.5 } });
    expect(elementMotion(SECTION - 1, FPS, SECTION, leaves).opacity).toBeLessThan(0.05);
  });

  it("stays put to the last frame when no exit was asked for", () => {
    const stays = motion({ exit: { type: "none", duration: 0.5 } });
    expect(elementMotion(SECTION - 1, FPS, SECTION, stays).opacity).toBe(1);
  });

  it("never leaves an element half-gone: every exit ends invisible", () => {
    for (const type of ["fade", "rise", "slide"] as const) {
      const at = elementMotion(SECTION, FPS, SECTION, motion({ exit: { type, duration: 0.5 } }));
      expect(at.opacity).toBeLessThan(0.05);
    }
  });

  it("does nothing at all when nothing was asked for", () => {
    const still = motion({ entry: { type: "none", duration: 0 }, exit: { type: "none", duration: 0 } });
    expect(elementMotion(0, FPS, SECTION, still)).toEqual({ opacity: 1, offsetX: 0, offsetY: 0 });
    expect(elementMotion(SECTION - 1, FPS, SECTION, still)).toEqual({ opacity: 1, offsetX: 0, offsetY: 0 });
  });

  it("does not let a long entry and a long exit overlap into a flicker", () => {
    // Both want two seconds of a one-second card. Squeezed rather than fought over.
    const crowded = motion({ entry: { type: "fade", duration: 2 }, exit: { type: "fade", duration: 2 } });
    const short = FPS;
    for (let frame = 0; frame <= short; frame += 5) {
      const at = elementMotion(frame, FPS, short, crowded);
      expect(at.opacity).toBeGreaterThanOrEqual(0);
      expect(at.opacity).toBeLessThanOrEqual(1);
    }
    expect(elementMotion(Math.round(short / 2), FPS, short, crowded).opacity).toBeGreaterThan(0);
  });
});

describe("an element that was never given motion", () => {
  it("still carries some, because there is no longer anything to inherit from", () => {
    // `entrance` was a card-wide control every element fell back to. It is
    // retired, so an absent value would mean a motionless element rather than
    // one that moves with its card — and nothing on a card should be defined by
    // what it does not say.
    expect(newCardText("a").motion.entry.type).toBe("rise");
    expect(newCardText("a").motion.exit.type).toBe("none");
  });
});

describe("the other things a card can carry", () => {
  const parse = (input: unknown) => bookendContentSchema.parse(input);

  it("takes an image with no picture chosen yet", () => {
    const card = parse({ kind: "card", elements: [newCardImage()] });
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements[0].kind).toBe("image");
    expect(card.elements[0]).not.toHaveProperty("assetKey", expect.anything());
  });

  it("takes each shape it offers", () => {
    for (const shape of ["rect", "ellipse", "line", "arrow"] as const) {
      const card = parse({ kind: "card", elements: [newCardShape(shape)] });
      if (card.kind !== "card") throw new Error("expected a card");
      const element = card.elements[0];
      expect(element.kind).toBe("shape");
      if (element.kind === "shape") expect(element.shape).toBe(shape);
    }
  });

  it("keeps a mixed card in the order it was built", () => {
    const card = parse({
      kind: "card",
      elements: [newCardShape("rect"), newCardText("over the top"), newCardImage()],
    });
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements.map((element) => element.kind)).toEqual(["shape", "text", "image"]);
  });
});
