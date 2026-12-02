import { describe, expect, it } from "vitest";
import { SCREEN_SCRIPT_SYSTEM_PROMPT, buildScriptPrompt, scriptSystemPrompt } from "@veyso/providers";
import type { AnalysedScene } from "@veyso/core";

/**
 * A recording nobody spoke over used to end with no narration at all: the
 * writer was handed an empty transcript and a rule against inventing anything
 * that was not in it, so it correctly produced nothing. The analysis describing
 * the same recording was right there and was never offered as the source.
 */
const scenes: AnalysedScene[] = [
  {
    start: 0,
    end: 20,
    description: "The user opens the reports page and starts a new request.",
    actions: ["clicks New report"],
    visualQuality: "good",
    relevance: 0.9,
  },
  {
    start: 20,
    end: 45,
    description: "A progress panel fills in while the report generates.",
    actions: [],
    visualQuality: "good",
    relevance: 0.5,
  },
];

const base = {
  projectName: "Reports demo",
  transcript: { text: "", segments: [] as { start: number; end: number; text: string }[] },
  visualScenes: scenes,
};

describe("scriptSystemPrompt", () => {
  it("writes from the screen when nothing was said", () => {
    expect(scriptSystemPrompt(base)).toBe(SCREEN_SCRIPT_SYSTEM_PROMPT);
  });

  it("rewrites the transcript when there is one", () => {
    const spoken = { ...base, transcript: { text: "hello", segments: [{ start: 0, end: 2, text: "hello" }] } };
    expect(scriptSystemPrompt(spoken)).not.toBe(SCREEN_SCRIPT_SYSTEM_PROMPT);
  });

  it("lets a hand-written prompt win either way", () => {
    expect(scriptSystemPrompt({ ...base, systemPrompt: "Write it as a limerick." })).toBe("Write it as a limerick.");
  });
});

describe("buildScriptPrompt without speech", () => {
  it("leads with what happens on screen", () => {
    const prompt = buildScriptPrompt(base);

    expect(prompt).toContain("What happens on screen");
    expect(prompt).toContain("opens the reports page");
  });

  it("carries each scene's own times, which is what syncs the narration", () => {
    const prompt = buildScriptPrompt(base);

    expect(prompt).toContain("[0.00 - 20.00]");
    expect(prompt).toContain("[20.00 - 45.00]");
  });

  it("passes on what was clicked", () => {
    expect(buildScriptPrompt(base)).toContain("clicks New report");
  });

  it("never prints an empty transcript heading", () => {
    // A "Transcript with timestamps:" followed by nothing reads as a
    // transcript that failed to arrive rather than one that never existed.
    expect(buildScriptPrompt(base)).not.toContain("Transcript with timestamps");
  });

  it("still uses the transcript when there is one", () => {
    const spoken = {
      ...base,
      transcript: { text: "so here we go", segments: [{ start: 0, end: 2, text: "so here we go" }] },
    };
    const prompt = buildScriptPrompt(spoken);

    expect(prompt).toContain("Transcript with timestamps");
    expect(prompt).toContain("so here we go");
  });
});
