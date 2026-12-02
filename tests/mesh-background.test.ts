import { describe, expect, it } from "vitest";
import { backgroundSchema, bookendSceneSchema } from "@veyso/core";

/**
 * Mesh is a fourth arm of the background union.
 *
 * A new arm rather than a fourteenth pattern: every pattern is a ground and a
 * shape in one other colour, and a two-colour mesh is indistinguishable from
 * Glow. These hold the arm to its shape, and hold the other three to being
 * untouched by its arrival.
 */
describe("a mesh background", () => {
  it("keeps its layout, ground and fields", () => {
    const parsed = backgroundSchema.parse({
      kind: "mesh",
      layout: "bloom",
      ground: "#2a3147",
      fields: ["#deecf2", "#e34a5d", "#424b67"],
    });
    expect(parsed).toEqual({
      kind: "mesh",
      layout: "bloom",
      ground: "#2a3147",
      fields: ["#deecf2", "#e34a5d", "#424b67"],
    });
  });

  it("falls back to drift when no arrangement was chosen", () => {
    const parsed = backgroundSchema.parse({ kind: "mesh", ground: "#000000", fields: ["#ffffff", "#ff0000"] });
    expect(parsed.kind === "mesh" && parsed.layout).toBe("drift");
  });

  it("takes two fields, because a three-colour palette only has two", () => {
    const parsed = backgroundSchema.parse({ kind: "mesh", ground: "#000000", fields: ["#ffffff", "#ff0000"] });
    expect(parsed.kind === "mesh" && parsed.fields.length).toBe(2);
  });

  it("refuses a mesh with nothing to draw", () => {
    expect(() => backgroundSchema.parse({ kind: "mesh", ground: "#000000", fields: [] })).toThrow();
  });

  it("refuses an arrangement that does not exist", () => {
    expect(() =>
      backgroundSchema.parse({ kind: "mesh", layout: "swirl", ground: "#000000", fields: ["#ffffff"] }),
    ).toThrow();
  });

  it("rides on a scene, and does not disturb one that never had a mesh", () => {
    const scene = bookendSceneSchema.parse({
      id: "head",
      type: "head",
      duration: 4,
      content: { kind: "card", title: "Hello" },
      background: { kind: "mesh", ground: "#2a3147", fields: ["#deecf2", "#e34a5d"] },
    });
    expect(scene.background?.kind).toBe("mesh");

    const plain = bookendSceneSchema.parse({
      id: "head",
      type: "head",
      duration: 4,
      content: { kind: "card", title: "Hello" },
      background: { kind: "color", color: "#0b1020" },
    });
    expect(plain.background).toEqual({ kind: "color", color: "#0b1020" });
  });
});
