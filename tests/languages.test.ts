import { describe, expect, it } from "vitest";
import {
  LANGUAGES,
  depthFor,
  fingerprint,
  languageByCode,
  lineBudget,
  measureLine,
  targetLanguages,
} from "@veyso/core";

describe("the language table", () => {
  it("has the twelve languages, each spoken by a model that supports it", () => {
    expect(LANGUAGES.map((l) => l.code).sort()).toEqual([
      "ar",
      "de",
      "en",
      "es",
      "fr",
      "hi",
      "ja",
      "ko",
      "ta",
      "te",
      "th",
      "tr",
    ]);
    expect(languageByCode("th")?.voiceModel).toBe("eleven_v3");
    expect(languageByCode("te")?.voiceModel).toBe("eleven_v3");
    expect(
      LANGUAGES.filter((l) => l.voiceModel === "eleven_v3")
        .map((l) => l.code)
        .sort(),
    ).toEqual(["te", "th"]);
  });
  it("writes Arabic right to left and measures Japanese, Korean and Thai in characters", () => {
    expect(languageByCode("ar")?.direction).toBe("rtl");
    expect(
      LANGUAGES.filter((l) => l.unit === "characters")
        .map((l) => l.code)
        .sort(),
    ).toEqual(["ja", "ko", "th"]);
  });
  it("never offers the source as a target", () => {
    expect(targetLanguages("en").map((l) => l.code)).not.toContain("en");
    expect(targetLanguages("de")).toHaveLength(11);
  });
});

describe("budgets", () => {
  it("gives a line its seconds at the language's pace, never below three", () => {
    const de = languageByCode("de")!;
    expect(lineBudget(10, de)).toBe(Math.floor(10 * de.pace * 0.9));
    expect(lineBudget(0.2, de)).toBe(3);
  });
  it("counts words, or characters without spaces", () => {
    expect(measureLine(" Rechnung  senden ", languageByCode("de")!)).toBe(2);
    expect(measureLine("請求書を 送信", languageByCode("ja")!)).toBe(6);
  });
});

describe("fingerprints", () => {
  it("ignores key order and changes when the content does", () => {
    expect(fingerprint({ a: 1, b: [1, 2] })).toBe(fingerprint({ b: [1, 2], a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
  it("treats undefined values as absent and is 16 hex characters", () => {
    expect(fingerprint({ a: 1, b: undefined })).toBe(fingerprint({ a: 1 }));
    expect(fingerprint("x")).toMatch(/^[0-9a-f]{16}$/);
  });
  it("is FNV-1a 64 of the canonical JSON", () => {
    expect(fingerprint("héllo")).toBe("7a6b1030c6a65f66");
  });
});

describe("which languages get the whole video", () => {
  it("is the seven the owner chose, and never the four voice-only ones", () => {
    const whole = LANGUAGES.filter((l) => l.wholeVideo)
      .map((l) => l.code)
      .sort();
    expect(whole).toEqual(["de", "en", "es", "fr", "ja", "ko", "th", "tr"].sort());
    for (const code of ["hi", "ar", "ta", "te"]) expect(languageByCode(code)!.wholeVideo).toBe(false);
  });
  it("makes a voice-only language at voice whatever was asked", () => {
    expect(depthFor(languageByCode("hi")!, "video")).toBe("voice");
    expect(depthFor(languageByCode("de")!, "video")).toBe("video");
    expect(depthFor(languageByCode("de")!, "voice")).toBe("voice");
  });
});
