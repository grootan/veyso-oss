import { describe, expect, it } from "vitest";
import { buildLaunchPagePrompt, launchTemplates, type VoiceTimeline } from "@veyso/core";

const base = {
  product: { name: "dashrendr", url: "https://dashrendr.com", pageText: "Customer analytics your users will use." },
  template: launchTemplates[0]!,
  logo: { kind: "wordmark" as const, text: "dashrendr", family: "Inter", matched: true, wanted: null },
  fonts: [],
  seconds: 52,
  narration: "Reports take weeks. Meet dashrendr.",
};

const sixSections: VoiceTimeline = {
  sentences: [
    { text: "Reports take weeks.", start: 0, end: 2.1, section: 0 },
    { text: "Every request queues.", start: 8.43, end: 10.9, section: 1 },
    { text: "Meet dashrendr.", start: 17.2, end: 18.6, section: 2 },
    { text: "Connect your data.", start: 23, end: 25, section: 3 },
    { text: "Hours, not weeks.", start: 38.06, end: 40, section: 4 },
    { text: "dashrendr.com", start: 47.5, end: 48.4, section: 5 },
  ],
  sections: [
    { start: 0, end: 2.1 },
    { start: 8.43, end: 10.9 },
    { start: 17.2, end: 18.6 },
    { start: 23, end: 25 },
    { start: 38.06, end: 40 },
    { start: 47.5, end: 48.4 },
  ],
  voiceEnd: 48.4,
};

describe("a launch page prompt with a measured voice", () => {
  it("is unchanged without a timeline", () => {
    expect(buildLaunchPagePrompt({ ...base, timeline: undefined })).toBe(buildLaunchPagePrompt(base));
    expect(buildLaunchPagePrompt(base)).toContain("1. Hook (0-6s)");
  });

  it("times each section from when its voice starts", () => {
    const prompt = buildLaunchPagePrompt({ ...base, timeline: sixSections });
    expect(prompt).toContain("1. Hook (0-8.4s)");
    expect(prompt).toContain("2. Problem (8.4-17.2s)");
    expect(prompt).toContain("4. Product (23-38.1s)");
    expect(prompt).toContain("6. Close (47.5-52s)");
  });

  it("gives the voice-over as a timed transcript", () => {
    const prompt = buildLaunchPagePrompt({ ...base, timeline: sixSections });
    expect(prompt).toContain("[8.4–10.9s] Every request queues.");
    expect(prompt).toContain("between its start and end time");
    expect(prompt).not.toContain("Pace each section to its share of the read");
  });

  it("lets the page choose section starts when the script has no named sections", () => {
    const prompt = buildLaunchPagePrompt({ ...base, timeline: { ...sixSections, sections: null } });
    expect(prompt).toContain("1. Hook. ");
    expect(prompt).not.toMatch(/1\. Hook \(/);
    expect(prompt).toContain("Start each section at the start time of a sentence");
  });
});
