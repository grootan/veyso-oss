import { describe, expect, it } from "vitest";
import { launchSourceLines, launchVersionTimeline, type VoiceTimeline } from "@veyso/core";

const script = "Reports take weeks.\n\nMeet dashrendr. Build it.";
const timeline: VoiceTimeline = {
  sentences: [
    { text: "Reports take weeks.", start: 0.2, end: 2, section: 0 },
    { text: "Meet dashrendr.", start: 9, end: 10.5, section: 1 },
    { text: "Build it.", start: 11, end: 12, section: 1 },
  ],
  sections: null,
  voiceEnd: 12,
};

describe("a launch film's English lines", () => {
  it("are timed by the voice when its timeline is kept", () => {
    const lines = launchSourceLines(script, 52, timeline);
    expect(lines.map((line) => [line.english, line.startAt])).toEqual([
      ["Reports take weeks.", 0.2],
      ["Meet dashrendr.", 9],
      ["Build it.", 11],
    ]);
    expect(lines[0]!.seconds).toBeCloseTo(1.8);
  });

  it("are shared out by length as before for a film with no timeline", () => {
    expect(launchSourceLines(script, 52, null)).toEqual(launchSourceLines(script, 52));
    expect(launchSourceLines(script, 52)[1]!.startAt).toBeGreaterThan(0);
  });

  it("ignore a timeline that does not match the script's sentences", () => {
    const other = { ...timeline, sentences: timeline.sentences.slice(0, 2) };
    expect(launchSourceLines(script, 52, other)).toEqual(launchSourceLines(script, 52));
  });

  it("read the timeline off a job's result, and nothing off a malformed one", () => {
    expect(
      launchVersionTimeline({ narration: { script, edited: false, budget: 90, modelId: "eleven_v4", timeline } }),
    ).toEqual(timeline);
    expect(launchVersionTimeline({ narration: { script } })).toBeNull();
    expect(launchVersionTimeline(null)).toBeNull();
    expect(launchVersionTimeline({ narration: { timeline: { sentences: "no" } } })).toBeNull();
  });
});
