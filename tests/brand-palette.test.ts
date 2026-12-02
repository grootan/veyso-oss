import { describe, expect, it } from "vitest";
import { BRAND_PALETTE_ID, brandBackgroundFor, brandPalette, isBrandConfigured, type BrandKit } from "@veyso/core";

/**
 * The workspace's own colours, as a backdrop.
 *
 * `brandBackground` could only ever produce a flat colour, so the four styles
 * a backdrop can take — solid, gradient, pattern, mesh — could only be drawn
 * from the 186-palette library, none of which is yours. A brand palette closes
 * that: `paletteBackground` already turns any palette into any of the four, so
 * one palette built from the kit gives all four for free.
 */
const kit = (over: Partial<BrandKit["colors"]> = {}): BrandKit =>
  ({
    website: "",
    colors: {
      text: "#f8fafc",
      background: "#0b1020",
      accent: "#ff6900",
      accentAlt: "#38bdf8",
      ...over,
    },
    titleFont: "Inter",
    bodyFont: "Inter",
    tone: "",
  }) as BrandKit;

describe("the brand palette", () => {
  it("carries the kit's four colours", () => {
    const palette = brandPalette(kit());
    expect(palette.colours).toEqual(["#0b1020", "#ff6900", "#38bdf8", "#f8fafc"]);
    expect(palette.id).toBe(BRAND_PALETTE_ID);
  });

  it("draws all four background styles, not just a flat colour", () => {
    for (const kind of ["color", "gradient", "pattern", "mesh"] as const) {
      expect(brandBackgroundFor(kind, kit()).kind).toBe(kind);
    }
  });

  it("uses the colour the kit calls the background as the ground", () => {
    // Not inferred from luminance. `paletteRoles` sorts an anonymous set of four
    // and, on the stock kit, picked the near-white text — putting the brand's
    // own background into the fields. The kit has already said which is which.
    const mesh = brandBackgroundFor("mesh", kit());
    if (mesh.kind !== "mesh") throw new Error("expected a mesh");
    expect(mesh.ground).toBe("#0b1020");
    expect(mesh.fields).toEqual(["#ff6900", "#38bdf8"]);
  });

  it("does the same for a light brand, without changing its mind", () => {
    const mesh = brandBackgroundFor("mesh", kit({ background: "#ffffff", text: "#111111" }));
    if (mesh.kind !== "mesh") throw new Error("expected a mesh");
    expect(mesh.ground).toBe("#ffffff");
  });

  it("keeps the text colour out of the backdrop", () => {
    // Captions are written in it; a backdrop wearing the same colour is one
    // they cannot be read on.
    const mesh = brandBackgroundFor("mesh", kit());
    if (mesh.kind !== "mesh") throw new Error("expected a mesh");
    expect([mesh.ground, ...mesh.fields]).not.toContain("#f8fafc");
  });
});

describe("whether a brand has actually been set", () => {
  it("is false for a kit nobody has touched", () => {
    // Every colour is the schema's own default. Defaulting a backdrop to this
    // would give every unconfigured workspace the same stock navy, which is the
    // stock-frame problem the recording-derived backdrop exists to avoid.
    expect(isBrandConfigured(kit())).toBe(false);
  });

  it("is true once any colour differs", () => {
    expect(isBrandConfigured(kit({ accent: "#7c3aed" }))).toBe(true);
    expect(isBrandConfigured(kit({ background: "#101828" }))).toBe(true);
  });

  it("is true when the kit says when it was configured", () => {
    // Survives somebody deliberately choosing a colour that matches a default.
    const stamped = { ...kit(), configuredAt: "2026-09-11T00:00:00.000Z" } as BrandKit;
    expect(isBrandConfigured(stamped)).toBe(true);
  });
});

describe("a brand set by its faces rather than its colours", () => {
  it("counts as configured", () => {
    // The real kit that exposed this: every colour on its default, both faces
    // changed to Space Grotesk. Checking only the palette hid the Brand row
    // from somebody who had plainly set a brand.
    const faces = { ...kit(), titleFont: "Space Grotesk", bodyFont: "Space Grotesk" } as BrandKit;
    expect(isBrandConfigured(faces)).toBe(true);
  });

  it("still says no when nothing at all has been touched", () => {
    expect(isBrandConfigured(kit())).toBe(false);
  });
});
