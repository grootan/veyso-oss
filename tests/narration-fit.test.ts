import { describe, expect, it } from "vitest";
import { buildTimeline } from "@veyso/timeline";
import {
  estimatedNarrationSeconds,
  narrationWordBudget,
  SPEAKING_WORDS_PER_SECOND,
  type NarratedScene,
} from "@veyso/core";

/**
 * Two narration lines must never speak at once.
 *
 * The builder used to pull a line back over its neighbour when it would
 * otherwise run past the end of the recording, and warn about it. The warning
 * was true and the output was still two people talking together — which is not
 * a quirk of the timeline drawing, it is a defect in a file somebody sends to a
 * customer, and which of the two voices you are hearing is not recoverable by
 * ear.
 *
 * So the sequence is the invariant and the tail is what gives. The real fix is
 * upstream — narration written to the time available — and this is what
 * guarantees the defect cannot reach a video when that fails.
 */
const scene = (id: string, start: number, end: number): NarratedScene & { id: string } => ({
  id,
  sourceStart: start,
  sourceEnd: end,
  narrationSeconds: 0,
});

function voiced(scenes: { id: string; start: number; end: number; seconds: number }[], recording: number) {
  const { timeline, warnings } = buildTimeline({
    body: { assetKey: "source/a.mp4", duration: recording },
    scenes: scenes.map((s) => ({ ...scene(s.id, s.start, s.end), script: `Line ${s.id}` })),
    voiceClips: scenes.map((s) => ({ sceneId: s.id, assetKey: `voice/${s.id}.mp3`, duration: s.seconds })),
  });
  const voice = timeline.audio.filter((track) => track.role === "body-voice");
  return { voice, warnings, timeline };
}

describe("narration that does not fit the recording", () => {
  it("never lets two lines play at the same time", () => {
    // Three lines totalling 30s of speech in a 20s recording — the case from
    // the timeline screenshot, where two ended up stacked in the voice lane.
    const { voice } = voiced(
      [
        { id: "a", start: 0, end: 7, seconds: 10 },
        { id: "b", start: 7, end: 14, seconds: 10 },
        { id: "c", start: 14, end: 20, seconds: 10 },
      ],
      20,
    );

    const inOrder = [...voice].sort((x, y) => x.startAt - y.startAt);
    for (let i = 1; i < inOrder.length; i++) {
      const previousEnd = inOrder[i - 1].startAt + inOrder[i - 1].duration;
      expect(inOrder[i].startAt).toBeGreaterThanOrEqual(previousEnd - 0.001);
    }
  });

  it("cuts the tail rather than moving it on top of its neighbour", () => {
    const { voice, warnings } = voiced(
      [
        { id: "a", start: 0, end: 10, seconds: 12 },
        { id: "b", start: 10, end: 20, seconds: 12 },
      ],
      20,
    );

    // The second line has 8s of room left and 12s of words.
    const second = voice.find((track) => track.id === "voice-b");
    expect(second?.duration).toBeCloseTo(8, 1);
    expect(warnings.join(" ")).toMatch(/cut short/);
  });

  it("says how much was lost, so it can be shortened by that much", () => {
    // A warning that says "too long" leaves somebody guessing. The number is
    // what makes it a task rather than a complaint.
    const { warnings } = voiced(
      [
        { id: "a", start: 0, end: 10, seconds: 12 },
        { id: "b", start: 10, end: 20, seconds: 12 },
      ],
      20,
    );
    expect(warnings.join(" ")).toMatch(/4\.0s longer/);
  });

  it("leaves out a line with nowhere left at all, rather than stacking it", () => {
    const { voice, warnings } = voiced(
      [
        { id: "a", start: 0, end: 10, seconds: 20 },
        { id: "b", start: 10, end: 20, seconds: 5 },
      ],
      20,
    );
    expect(voice.map((track) => track.id)).toEqual(["voice-a"]);
    expect(warnings.join(" ")).toMatch(/nowhere left/);
  });

  it("keeps every line whole when the narration does fit", () => {
    // The ordinary case must be untouched by any of this.
    const { voice, warnings } = voiced(
      [
        { id: "a", start: 0, end: 10, seconds: 6 },
        { id: "b", start: 10, end: 20, seconds: 6 },
      ],
      20,
    );
    expect(voice.map((track) => track.duration)).toEqual([6, 6]);
    expect(warnings.join(" ")).not.toMatch(/cut short|nowhere left/);
    // And each line still starts on the moment it was written for.
    expect(voice.find((track) => track.id === "voice-b")?.startAt).toBeCloseTo(10, 1);
  });

  it("keeps the captions to what is actually heard", () => {
    // A caption outlasting the audio it transcribes is the same defect wearing
    // a different hat: words on screen that nobody is saying.
    const { timeline } = voiced(
      [
        { id: "a", start: 0, end: 10, seconds: 12 },
        { id: "b", start: 10, end: 20, seconds: 12 },
      ],
      20,
    );
    const voice = timeline.audio.filter((track) => track.role === "body-voice");
    for (const line of timeline.captions?.lines ?? []) {
      const track = voice.find((candidate) => Math.abs(candidate.startAt - line.startAt) < 0.01);
      if (track) expect(line.duration).toBeCloseTo(track.duration, 2);
    }
  });
});

/**
 * The budget the narration is written to.
 *
 * The prompt used to say "one or two sentences a narrator can read in the time
 * available", which is not a number, and a model handed no number writes to the
 * sense of the sentence rather than to the clock. This is what turns "fits the
 * recording" from a hope into an instruction.
 */
describe("the word budget given to the writing", () => {
  it("is under the arithmetic, not equal to it", () => {
    // Synthesis is not metronomic: commas and long sentences take longer than
    // a word count suggests. A budget computed exactly fits on average and
    // overruns about half the time, which is the same as not fitting.
    const exact = 60 * SPEAKING_WORDS_PER_SECOND;
    expect(narrationWordBudget(60)).toBeLessThan(exact);
    expect(narrationWordBudget(60)).toBeGreaterThan(exact * 0.7);
  });

  it("round-trips against the estimate it is paired with", () => {
    // The budget and the estimate are two halves of one rule. If a script
    // written to the budget were estimated as longer than the recording, the
    // cut planner would start removing footage to make room for words that
    // were supposed to fit in the first place.
    for (const seconds of [10, 31.5, 60, 240]) {
      expect(estimatedNarrationSeconds(narrationWordBudget(seconds))).toBeLessThanOrEqual(seconds);
    }
  });

  it("answers nonsense with nothing rather than a negative budget", () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(narrationWordBudget(bad)).toBe(0);
    }
  });

  it("never returns a budget of zero words for a real recording", () => {
    // A very short bookend still gets to say something.
    expect(narrationWordBudget(0.5)).toBeGreaterThanOrEqual(1);
  });
});
