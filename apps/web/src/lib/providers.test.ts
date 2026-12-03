import { describe, expect, it } from "vitest";
import { gapSentence } from "./providers.js";

/**
 * `/ready` decides which providers are unconfigured — the client cannot, since
 * a voice client with a key but no narrator is named "elevenlabs" and still
 * cannot speak. This turns that answer into something a screen can say.
 */

describe("gapSentence", () => {
  it("reads as one sentence for a single gap", () => {
    expect(gapSentence(["voice"])).toBe("Narration is not configured.");
  });

  it("joins two gaps with and", () => {
    expect(gapSentence(["transcription", "voice"])).toBe("Transcription and narration are not configured.");
  });

  it("uses a list for three", () => {
    expect(gapSentence(["transcription", "script", "voice"])).toBe(
      "Transcription, the script model and narration are not configured.",
    );
  });

  it("is empty when there is nothing to say", () => {
    expect(gapSentence([])).toBe("");
  });
});
