import { describe, expect, it } from "vitest";
import { meshLayers, paletteFamily, paletteRoles, palettes, type Palette } from "@veyso/core";

/**
 * A palette is three or four colours in no particular order.
 *
 * Everything a backdrop needs is read off them rather than stored beside them,
 * because the lists run both ways — some open dark and end light, some the
 * reverse — and anything that trusted the written order would draw half of
 * them inside out.
 */
const find = (id: number): Palette => {
  const palette = palettes.find((one) => one.id === id);
  if (!palette) throw new Error(`no palette ${id}`);
  return palette;
};

const luminance = (colour: string) => {
  const value = parseInt(colour.slice(1), 16);
  return (0.2126 * ((value >> 16) & 255) + 0.7152 * ((value >> 8) & 255) + 0.0722 * (value & 255)) / 255;
};

describe("the palette list", () => {
  it("is the whole list, with unique ids", () => {
    expect(palettes.length).toBe(186);
    expect(new Set(palettes.map((one) => one.id)).size).toBe(186);
  });

  it("holds only real colours, three or four of them", () => {
    for (const palette of palettes) {
      expect(palette.colours.length === 3 || palette.colours.length === 4).toBe(true);
      for (const colour of palette.colours) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe("reading roles off a palette", () => {
  it("grounds on an end, never on a middle colour", () => {
    for (const palette of palettes) {
      const { ground } = paletteRoles(palette);
      const lit = palette.colours.map(luminance);
      expect(luminance(ground) === Math.min(...lit) || luminance(ground) === Math.max(...lit)).toBe(true);
    }
  });

  it("keeps every other colour as a field", () => {
    for (const palette of palettes) {
      const { ground, fields } = paletteRoles(palette);
      expect(fields.length).toBe(palette.colours.length - 1);
      expect(fields).not.toContain(ground);
    }
  });

  it("puts the colour furthest from the ground first, whichever way the palette runs", () => {
    for (const palette of palettes) {
      const { ground, fields } = paletteRoles(palette);
      const gap = (colour: string) => Math.abs(luminance(colour) - luminance(ground));
      for (const field of fields) expect(gap(fields[0])).toBeGreaterThanOrEqual(gap(field));
    }
  });

  it("reads a three-colour palette as a ground and two fields", () => {
    const roles = paletteRoles(find(1));
    expect(roles.fields.length).toBe(2);
  });
});

describe("filing a palette by its colour", () => {
  it("calls a palette with no colour in it neutral", () => {
    expect(paletteFamily(["#888888", "#f0f0f0", "#ffffff", "#fbe9e0"])).toBe("Neutral");
  });

  it("files by the liveliest colour, not the first or the biggest", () => {
    // A near-white opens this one; the red is what it is for.
    expect(paletteFamily(["#deecf2", "#e34a5d", "#424b67", "#2a3147"])).toBe("Red");
    expect(paletteFamily(["#eeeeee", "#72c9a5", "#3a3e45", "#242930"])).toBe("Green");
  });

  it("gives every palette a family", () => {
    for (const palette of palettes) expect(palette.family).toBe(paletteFamily(palette.colours));
  });
});

describe("painting a mesh", () => {
  const fields = ["#ff0000", "#00ff00", "#0000ff"];

  it("fades each field to its own colour at zero alpha, never to transparent", () => {
    // `transparent` is transparent *black*, so a blob that fades to it picks
    // up a grey halo — the exact thing that makes a hand-rolled mesh muddy.
    const layers = meshLayers("drift", fields);
    expect(layers.join(" ")).not.toContain("transparent");
    expect(layers[0]).toContain("rgba(255,0,0,0)");
  });

  it("draws every blob the arrangement asks for", () => {
    expect(meshLayers("drift", fields).length).toBe(4);
    expect(meshLayers("bloom", fields).length).toBe(3);
  });

  it("wraps back to the first field when a palette has fewer than the arrangement wants", () => {
    const two = ["#ff0000", "#00ff00"];
    const layers = meshLayers("drift", two);
    expect(layers.length).toBe(4);
    expect(layers.every((layer) => !layer.includes("undefined"))).toBe(true);
  });
});
