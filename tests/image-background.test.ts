import { describe, expect, it } from "vitest";
import { backgroundSchema } from "@veyso/core";
import { buildTimeline } from "@veyso/timeline";

/**
 * An image behind a card.
 *
 * The shape and the renderer both carried this from the start; only the editor
 * hid it, coercing `image` to `color` in the style menu so it could be neither
 * chosen nor seen. These cover the path the editor now opens — that the value
 * it writes is valid, and that it survives a build rather than being quietly
 * flattened into a colour on the way to the renderer.
 */
const CARD = { kind: "card", title: "Hello" } as const;

describe("an image background", () => {
  it("is a background the schema accepts", () => {
    const parsed = backgroundSchema.parse({ kind: "image", assetKey: "shot.png" });
    expect(parsed).toMatchObject({ kind: "image", assetKey: "shot.png" });
    // Text over a photograph needs a scrim, so there is always one.
    expect(parsed).toHaveProperty("dim");
  });

  it("refuses to be an image with no picture", () => {
    expect(() => backgroundSchema.parse({ kind: "image" })).toThrow();
  });

  it("survives being built into a timeline", () => {
    const { timeline } = buildTimeline({
      projectName: "Picture",
      body: { assetKey: "body.mp4", duration: 30 },
      head: {
        duration: 4,
        content: CARD,
        background: { kind: "image", assetKey: "shot.png", dim: 0.5 },
      },
    });
    expect(timeline.sections.head?.background).toMatchObject({
      kind: "image",
      assetKey: "shot.png",
      dim: 0.5,
    });
  });
});
