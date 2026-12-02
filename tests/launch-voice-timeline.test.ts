import { describe, expect, it } from "vitest";
import {
  filmSecondsFor,
  formatSeconds,
  launchScriptSections,
  scriptSentences,
  sectionBeats,
  speechMarkup,
  voiceTimeline,
  type Alignment,
} from "@veyso/core";
import fixture from "./fixtures/elevenlabs-launch-alignment.json" with { type: "json" };

/**
 * An alignment shaped like ElevenLabs': one entry per character of the text
 * that was sent (pause markup included), each lasting `step` seconds. A
 * `<break time="Ns" />` holds the clock for N seconds, as the voice does.
 */
function fakeAlignment(script: string, step = 0.05): Alignment {
  const sent = speechMarkup(script);
  const characters: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let clock = 0;
  for (let index = 0; index < sent.length; index += 1) {
    const tag = /^<break time="([\d.]+)s" \/>/.exec(sent.slice(index));
    if (tag) {
      for (const char of tag[0]) {
        characters.push(char);
        starts.push(clock);
        ends.push(clock);
      }
      clock += Number(tag[1]);
      index += tag[0].length - 1;
      continue;
    }
    characters.push(sent[index]!);
    starts.push(clock);
    clock += step;
    ends.push(clock);
  }
  return { characters, starts, ends };
}

const SIX = [
  "Reports take weeks.",
  "Every request queues. Every chart waits.",
  "Meet dashrendr.",
  "Connect your data. Pick a chart. Share it.",
  "Hours, not weeks.",
  "dashrendr.com",
].join("\n\n");

describe("a launch script's sections", () => {
  it("are its non-empty paragraphs", () => {
    expect(launchScriptSections(SIX)).toHaveLength(6);
    expect(launchScriptSections("One.\n\n   \n\nTwo.\n \nThree.")).toEqual(["One.", "Two.", "Three."]);
    expect(launchScriptSections("Just one paragraph. Two sentences.")).toEqual(["Just one paragraph. Two sentences."]);
  });

  it("split into spoken sentences without pause markers", () => {
    expect(scriptSentences("Meet dashrendr. [1s] Build it yourself!")).toEqual([
      "Meet dashrendr.",
      "Build it yourself!",
    ]);
  });
});

describe("the voice timeline", () => {
  it("times every sentence and section from the alignment", () => {
    const timeline = voiceTimeline(SIX, fakeAlignment(SIX))!;
    expect(timeline).not.toBeNull();
    expect(timeline.sentences.map((one) => one.text)).toEqual([
      "Reports take weeks.",
      "Every request queues.",
      "Every chart waits.",
      "Meet dashrendr.",
      "Connect your data.",
      "Pick a chart.",
      "Share it.",
      "Hours, not weeks.",
      "dashrendr.com",
    ]);
    expect(timeline.sentences.map((one) => one.section)).toEqual([0, 1, 1, 2, 3, 3, 3, 4, 5]);
    expect(timeline.sentences[0]!.start).toBe(0);
    for (const [index, sentence] of timeline.sentences.entries()) {
      expect(sentence.end).toBeGreaterThan(sentence.start);
      if (index > 0) expect(sentence.start).toBeGreaterThanOrEqual(timeline.sentences[index - 1]!.end);
    }
    expect(timeline.sections).toHaveLength(6);
    expect(timeline.sections![3]!.start).toBe(timeline.sentences[4]!.start);
    expect(timeline.voiceEnd).toBe(timeline.sentences.at(-1)!.end);
  });

  it("holds a pause without its markup breaking the match", () => {
    const script = "Meet dashrendr. [1s] Build it yourself.";
    const timeline = voiceTimeline(script, fakeAlignment(script))!;
    expect(timeline).not.toBeNull();
    const [first, second] = timeline.sentences;
    expect(second!.start - first!.end).toBeGreaterThanOrEqual(1);
  });

  it("ignores case, punctuation and spacing differences", () => {
    const alignment = fakeAlignment("MEET   dashrendr!! build it");
    expect(voiceTimeline("Meet dashrendr. Build it.", alignment)).not.toBeNull();
  });

  it("has no named sections unless there are exactly six", () => {
    const four = "One.\n\nTwo.\n\nThree.\n\nFour.";
    const timeline = voiceTimeline(four, fakeAlignment(four))!;
    expect(timeline.sections).toBeNull();
    expect(timeline.sentences).toHaveLength(4);
  });

  it("survives a sentence with no letters", () => {
    // "…" splits off as a sentence of its own, with nothing in it to speak.
    const script = "Meet dashrendr. … Build it.";
    const timeline = voiceTimeline(script, fakeAlignment(script))!;
    expect(timeline.sentences.map((one) => one.text)).toEqual(["Meet dashrendr.", "…", "Build it."]);
    expect(timeline.sentences[1]!.start).toBe(timeline.sentences[2]!.start);
  });

  it("is null when the alignment is missing or says something else", () => {
    expect(voiceTimeline(SIX, null)).toBeNull();
    expect(voiceTimeline("Meet dashrendr.", fakeAlignment("Meet someone else."))).toBeNull();
    expect(voiceTimeline("Meet dashrendr.", fakeAlignment("Meet dashrendr. And more words."))).toBeNull();
  });

  it("matches what ElevenLabs actually returns, pause and number included", () => {
    const timeline = voiceTimeline(fixture.text, fixture.alignment);
    expect(timeline).not.toBeNull();
    expect(timeline!.sentences).toHaveLength(6);
    // The real eleven_v4 alignment echoes `<break time="1s" />` as zero-duration characters and showed no 1s hold, so the pause length is not asserted.
    const { sentences } = timeline!;
    sentences.forEach((sentence, i) => {
      expect(sentence.end).toBeGreaterThan(sentence.start);
      if (i > 0) expect(sentence.start).toBeGreaterThanOrEqual(sentences[i - 1]!.end);
    });
    expect(timeline!.voiceEnd).toBe(sentences.at(-1)!.end);
  });
});

describe("the film's length", () => {
  const ending = (voiceEnd: number) => ({ sentences: [], sections: null, voiceEnd });

  it("is the look's length while the voice fits", () => {
    expect(filmSecondsFor(52, null)).toBe(52);
    expect(filmSecondsFor(52, ending(45))).toBe(52);
  });

  it("grows to hold a long voice, by at most a fifth", () => {
    expect(filmSecondsFor(52, ending(53.04))).toBe(55.1);
    expect(filmSecondsFor(52, ending(90))).toBe(62.4);
  });
});

describe("section beats", () => {
  it("start each section where its voice starts and end at the film's end", () => {
    const timeline = voiceTimeline(SIX, fakeAlignment(SIX, 0.3))!;
    const beats = sectionBeats(timeline, 52)!;
    expect(beats).toHaveLength(7);
    expect(beats[0]).toBe(0);
    expect(beats[6]).toBe(52);
    expect(beats[2]).toBe(Math.round(timeline.sections![2]!.start * 10) / 10);
    for (let index = 1; index < beats.length; index += 1) expect(beats[index]!).toBeGreaterThan(beats[index - 1]!);
  });

  it("are null without named sections", () => {
    const four = "One.\n\nTwo.\n\nThree.\n\nFour.";
    expect(sectionBeats(voiceTimeline(four, fakeAlignment(four))!, 52)).toBeNull();
  });

  it("keep the close at least a second long when the voice runs to the end", () => {
    const timeline = {
      sentences: [],
      voiceEnd: 52,
      sections: [0, 8, 16, 24, 40, 51.9].map((start) => ({ start, end: start + 1 })),
    };
    const beats = sectionBeats(timeline, 52)!;
    expect(beats[6]! - beats[5]!).toBeGreaterThanOrEqual(1);
  });

  it("are written without trailing zeros", () => {
    expect(formatSeconds(6)).toBe("6");
    expect(formatSeconds(8.44)).toBe("8.4");
    expect(formatSeconds(8.0001)).toBe("8");
  });
});
