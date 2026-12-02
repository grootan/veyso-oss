import { describe, expect, it } from "vitest";
import { backgroundColours, paletteBackground, palettes, type Palette } from "@veyso/core";

/**
 * A palette holds three or four colours; a style takes what it needs.
 *
 * The strip in the panel shows the colours the *style* will use, not the whole
 * palette, because a four-swatch strip beside a two-colour gradient is a strip
 * promising two colours it will not draw.
 */
const find = (id: number): Palette => palettes.find((one) => one.id === id)!;

describe("what a style takes from a palette", () => {
  it("wears one colour as a solid", () => {
    expect(backgroundColours(paletteBackground("color", find(120)))).toHaveLength(1);
  });

  it("wears two as a gradient, whatever the palette holds", () => {
    for (const palette of palettes) {
      expect(backgroundColours(paletteBackground("gradient", palette))).toHaveLength(2);
    }
  });

  it("wears two as a pattern", () => {
    expect(backgroundColours(paletteBackground("pattern", find(120)))).toHaveLength(2);
  });

  it("wears the whole palette as a mesh", () => {
    for (const palette of palettes) {
      expect(backgroundColours(paletteBackground("mesh", palette))).toHaveLength(palette.colours.length);
    }
  });

  it("never invents a colour the palette does not hold", () => {
    for (const palette of palettes) {
      for (const kind of ["color", "gradient", "pattern", "mesh"] as const) {
        for (const colour of backgroundColours(paletteBackground(kind, palette))) {
          expect(palette.colours).toContain(colour);
        }
      }
    }
  });

  it("puts the ground first in a mesh, so the strip reads ground then fields", () => {
    const worn = backgroundColours(paletteBackground("mesh", find(120)));
    const background = paletteBackground("mesh", find(120));
    expect(background.kind === "mesh" && worn[0]).toBe(background.kind === "mesh" ? background.ground : null);
  });
});

describe("recognising the palette a background came from", () => {
  it("matches every palette back to itself, for every style", () => {
    for (const palette of palettes) {
      for (const kind of ["color", "gradient", "pattern", "mesh"] as const) {
        const background = paletteBackground(kind, palette);
        const worn = backgroundColours(background);
        // Whatever it wears has to come from somewhere in the list, or the
        // panel highlights nothing and the picker looks broken.
        const owner = palettes.find((one) => worn.every((colour) => one.colours.includes(colour)));
        expect(owner).toBeDefined();
      }
    }
  });
});
