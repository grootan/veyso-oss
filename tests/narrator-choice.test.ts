import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brandKitSchema, defaultBrandKit } from "@veyso/core";

/**
 * Who reads the narration, and where that choice lives.
 *
 * On the brand kit rather than in provider settings, because a narrator is
 * part of how a company sounds — the same answer as the tone, given once and
 * on the same page. The deployment-wide `elevenLabsVoiceId` stays underneath
 * as the fallback, which is what a self-hosted install with one kit has always
 * used and what an account that has not chosen still gets.
 */
describe("the narrator on the kit", () => {
  it("is absent until somebody chooses one", () => {
    // Absent means "whatever the deployment uses", which has to stay the
    // default — every kit saved before this existed has no voice on it.
    expect(defaultBrandKit.voiceId).toBeUndefined();
  });

  it("keeps an opaque id without interpreting it", () => {
    const parsed = brandKitSchema.parse({ voiceId: "JBFqnCBsd6RMkjVDRZzb" });
    expect(parsed.voiceId).toBe("JBFqnCBsd6RMkjVDRZzb");
  });

  it("refuses something too long to be one", () => {
    // Bounded rather than validated: ElevenLabs owns the format, and a rule
    // here would start refusing ids the day they change it.
    expect(brandKitSchema.safeParse({ voiceId: "x".repeat(65) }).success).toBe(false);
  });

  it("survives a kit that has every other field set", () => {
    const kit = brandKitSchema.parse({ ...defaultBrandKit, voiceId: "abc123" });
    expect(kit.voiceId).toBe("abc123");
    expect(kit.titleFont).toBe(defaultBrandKit.titleFont);
  });
});

/**
 * The rule the pure tests cannot reach: the picker has to actually be read.
 *
 * A setting nothing consults is a control that appears to work, which is worse
 * than no control — somebody chooses a narrator, hears a different one, and
 * has no way to tell whether they or the software are wrong.
 */
describe("the pipeline honours it", () => {
  const source = readFileSync(join(import.meta.dirname, "..", "apps", "worker", "src", "launch.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("reads the kit's voice", () => {
    expect(source).toContain("readBrandKit");
    expect(source).toMatch(/voiceId:\s*kit\.voiceId/);
  });

  it("falls back to the deployment's own setting", () => {
    // Not instead of — underneath. An account that has chosen nothing must
    // keep working exactly as it did.
    expect(source).toMatch(/voiceId\s*\|\|\s*settings\.elevenLabsVoiceId/);
  });
});
