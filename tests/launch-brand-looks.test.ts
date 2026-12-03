import { describe, expect, it } from "vitest";
import {
  buildLaunchPagePrompt,
  launchTemplates,
  pickLaunchTemplate,
  withSiteFont,
  type LaunchTemplate,
} from "@veyso/core";

/**
 * A film made from a website is drawn in a look that uses its colours, in its
 * typeface when we bundle it, and told about its second accent.
 */
describe("looks drawn in the customer's colours", () => {
  it("are the six written around the accent colour", () => {
    expect(launchTemplates.filter((one) => one.brandColours).map((one) => one.id)).toEqual([
      "warm-editorial",
      "cinematic-minimal",
      "playful-gradient",
      "dark-premium",
      "red-to-green",
      "kinetic-type",
    ]);
  });

  it("are the only ones picked for a website's film, at every draw", () => {
    for (const draw of [0, 0.2, 0.5, 0.8, 0.999, 1]) {
      expect(pickLaunchTemplate(() => draw, { brandColours: true }).brandColours).toBe(true);
    }
    // Otherwise any look may be drawn, the fixed-palette ones included.
    expect(pickLaunchTemplate(() => 0).id).toBe("neon");
  });
});

describe("the website's typeface", () => {
  const neon = launchTemplates.find((one) => one.id === "neon") as LaunchTemplate;

  it("takes the headlines and the text, and leaves the look's monospace", () => {
    expect(withSiteFont(neon, "Manrope").fonts).toEqual({ display: "Manrope", body: "Manrope", mono: neon.fonts.mono });
    expect(withSiteFont(neon, undefined)).toBe(neon);
  });

  it("is what the page is told to use", () => {
    const prompt = buildLaunchPagePrompt({
      product: { name: "dashrendr", website: "https://dashrendr.com" },
      template: withSiteFont(neon, "Manrope"),
      logo: { kind: "wordmark", text: "dashrendr", fontFamily: "Inter" },
      fonts: [],
      brand: { accent: "#84cc16", background: "#000000", text: "#f8fafc", accentAlt: "#7d8fd6" },
    } as Parameters<typeof buildLaunchPagePrompt>[0]);
    expect(prompt).toContain("Use Manrope for headlines, Manrope for body text");
    expect(prompt).toContain("second accent #7d8fd6");
  });
});
