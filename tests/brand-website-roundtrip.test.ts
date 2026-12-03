import { describe, expect, it } from "vitest";
import { brandKitSchema, defaultBrandKit } from "@veyso/core";

/**
 * The address surviving the trip from onboarding to the settings page.
 *
 * The settings panel prefills its field from `brandKit.website`, so everything
 * between the two has to keep it: the schema, the round trip through the JSON
 * column, and the save that stamps `configuredAt` on the way past. A single
 * link dropping it produces a field that is simply empty, which looks like the
 * prefill is broken rather than like the value was never stored.
 */
describe("the product address, stored", () => {
  it("is part of the kit rather than something beside it", () => {
    const kit = brandKitSchema.parse({ website: "https://acme.com" });
    expect(kit.website).toBe("https://acme.com");
  });

  it("survives the parse the settings read performs", () => {
    // describeSettings re-parses whatever the JSON column holds, so a kit
    // written by one release is read by the next through this.
    const stored = { ...defaultBrandKit, website: "https://acme.com", configuredAt: "2026-09-21T00:00:00Z" };
    expect(brandKitSchema.catch(defaultBrandKit).parse(stored).website).toBe("https://acme.com");
  });

  it("survives a kit written before the field existed", () => {
    // The column is JSON and holds whatever the release that wrote it put
    // there. An older kit has no website at all and must come back complete
    // rather than with a hole the panel has to guess at.
    const old = { colors: { accent: "#ff6900" }, titleFont: "Inter", bodyFont: "Inter" };
    const kit = brandKitSchema.catch(defaultBrandKit).parse(old);
    expect(kit.website).toBe("");
    expect(kit.colors.accent).toBe("#ff6900");
  });

  it("is not lost when the save stamps configuredAt over it", () => {
    // What the API does on the way through: spread the kit, add the stamp. A
    // spread that replaced rather than merged would drop everything else.
    const sent = { ...defaultBrandKit, website: "https://acme.com" };
    const stamped = { ...sent, configuredAt: new Date().toISOString() };

    const kit = brandKitSchema.parse(stamped);
    expect(kit.website).toBe("https://acme.com");
    expect(kit.configuredAt).toBeTruthy();
  });

  it("keeps an address long enough to be real, and refuses one that is not", () => {
    const long = `https://${"a".repeat(180)}.com`;
    expect(brandKitSchema.parse({ website: long }).website).toBe(long);
    // 200 is the column's promise; something longer is a paste accident, and
    // storing it would fail further down where the message is less clear.
    expect(() => brandKitSchema.parse({ website: "x".repeat(201) })).toThrow();
  });
});
