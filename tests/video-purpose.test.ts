import { describe, expect, it } from "vitest";
import { purposeGuidance, videoPurposes } from "@veyso/core";
import { SCRIPT_SYSTEM_PROMPT, scriptSystemPrompt } from "@veyso/providers";

/**
 * What kind of video this is, and whether saying so changes the script.
 *
 * Tone and audience already reach the model, but neither says what the video is
 * doing — a walkthrough and a release note about the same recording want
 * different scripts. The point of the setting is that it moves the writing, so
 * these check it arrives as direction rather than as a label the model has to
 * interpret.
 */
const base = {
  projectName: "Veyso",
  transcript: { text: "", segments: [] as { start: number; end: number; text: string }[] },
  durationSeconds: 120,
} as Parameters<typeof scriptSystemPrompt>[0];

describe("the kind of video being made", () => {
  it("offers a product walkthrough", () => {
    expect(videoPurposes.some((purpose) => purpose.id === "walkthrough")).toBe(true);
  });

  it("gives every purpose real direction, not just a name", () => {
    for (const purpose of videoPurposes) {
      // A label a model has to interpret is not guidance. These are sentences.
      expect(purpose.guidance.length).toBeGreaterThan(80);
      expect(purpose.hint.length).toBeGreaterThan(10);
    }
  });

  it("reaches the writing instructions", () => {
    const prompt = scriptSystemPrompt({ ...base, purpose: "walkthrough" });
    expect(prompt).toContain(purposeGuidance("walkthrough"));
  });

  it("changes the instructions from the ones without it", () => {
    const plain = scriptSystemPrompt(base);
    const walkthrough = scriptSystemPrompt({ ...base, purpose: "walkthrough" });
    const announcement = scriptSystemPrompt({ ...base, purpose: "feature" });
    expect(walkthrough).not.toBe(plain);
    expect(walkthrough).not.toBe(announcement);
  });

  it("ignores a purpose nobody defined", () => {
    expect(scriptSystemPrompt({ ...base, purpose: "nonsense" })).toBe(scriptSystemPrompt(base));
    expect(purposeGuidance("nonsense")).toBeNull();
  });

  it("leaves a hand-written prompt completely alone", () => {
    // Somebody who wrote their own instructions has said what they want; adding
    // ours underneath would be overruling them quietly.
    const custom = scriptSystemPrompt({ ...base, systemPrompt: "Write it as a limerick.", purpose: "walkthrough" });
    expect(custom).toBe("Write it as a limerick.");
  });

  it("still writes from the transcript when there is one", () => {
    const spoken = {
      ...base,
      transcript: {
        text: "",
        segments: Array.from({ length: 20 }, (_, i) => ({ start: i * 5, end: i * 5 + 4, text: `line ${i}` })),
      },
      purpose: "walkthrough",
    };
    // The purpose changes the direction, not which prompt is chosen.
    expect(scriptSystemPrompt(spoken)).toContain(SCRIPT_SYSTEM_PROMPT);
  });
});
