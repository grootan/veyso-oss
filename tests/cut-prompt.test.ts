import { describe, expect, it } from "vitest";
import { CUT_SYSTEM_PROMPT, buildCutPrompt } from "@veyso/providers";

/**
 * The prompt is the guardrail. Asked for free-form ranges, a model removed
 * twelve seconds of narration and left a twenty-five second silence in place;
 * asked to pick from a numbered list of stretches that provably contain no
 * speech, the same mistake has nowhere to happen.
 *
 * So these check the shape of the question, not the quality of the answer.
 */
const candidates = [
  { id: "gap_01", start: 84.18, end: 109.24, duration: 25.06 },
  { id: "gap_02", start: 118.16, end: 130.18, duration: 12.02 },
];

const transcript = {
  segments: [
    { start: 72.12, end: 84.18, text: "so I'll ask it to generate the report now" },
    { start: 109.24, end: 111.64, text: "and there it is" },
    { start: 130.18, end: 134.02, text: "which we can open as a PDF" },
  ],
};

describe("buildCutPrompt", () => {
  it("names every candidate with its id and timing", () => {
    const prompt = buildCutPrompt({ durationSeconds: 144.16, candidates, transcript });

    expect(prompt).toContain("gap_01");
    expect(prompt).toContain("gap_02");
    expect(prompt).toContain("84.18");
    expect(prompt).toContain("25.1s");
  });

  it("quotes what was said either side of a candidate", () => {
    // Without this the model is choosing between bare timestamps, which is the
    // same blind guess the free-form version was making.
    const prompt = buildCutPrompt({ durationSeconds: 144.16, candidates, transcript });

    expect(prompt).toContain("generate the report now");
    expect(prompt).toContain("and there it is");
  });

  it("says what was on screen during a candidate when the analysis exists", () => {
    const prompt = buildCutPrompt({
      durationSeconds: 144.16,
      candidates,
      transcript,
      visualScenes: [
        {
          start: 70,
          end: 110,
          description: "A progress spinner while the report generates.",
          actions: [],
          visualQuality: "good" as const,
          relevance: 0.4,
        },
      ],
    });

    expect(prompt).toContain("progress spinner");
  });

  it("asks for nothing when there is nothing to choose between", () => {
    const prompt = buildCutPrompt({ durationSeconds: 144.16, candidates: [], transcript });

    expect(prompt).toMatch(/no removable stretches/i);
  });
});

describe("CUT_SYSTEM_PROMPT", () => {
  it("asks the model to choose from the list rather than name its own ranges", () => {
    expect(CUT_SYSTEM_PROMPT).toMatch(/\bid\b/i);
    // The old prompt's instruction to invent ranges is what produced the
    // wrong-side cuts, so its absence is the behaviour under test.
    expect(CUT_SYSTEM_PROMPT).not.toMatch(/name the stretches/i);
  });
});
