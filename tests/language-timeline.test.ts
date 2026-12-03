import { describe, expect, it } from "vitest";
import {
  SUPERSEDED_SOURCE,
  UPDATE_ERROR,
  failedUpdate,
  languageByCode,
  languageIsMade,
  languageCues,
  languageTimeline,
  madeVersionOf,
  readMadeVersion,
  readTexts,
  screenTextMaximum,
  screenTexts,
  textLimit,
  timelineDuration,
  timelineSchema,
  type TimelineLanguageLine,
  type TranslatedText,
} from "@veyso/core";

const de = languageByCode("de")!;
const ja = languageByCode("ja")!;

function demo() {
  return timelineSchema.parse({
    sections: {
      head: {
        id: "head",
        type: "head",
        duration: 4,
        content: { kind: "card", elements: [{ id: "t1", kind: "text", text: "How to use Acme", role: "title" }] },
      },
      body: {
        id: "body",
        type: "body",
        assetKey: "rec.mp4",
        duration: 20,
        focus: [
          {
            id: "f1",
            mode: "callout",
            start: 2,
            duration: 2,
            label: "Click New invoice",
            target: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
          },
          { id: "f2", mode: "zoom", start: 6, duration: 2 },
        ],
      },
      end: {
        id: "end",
        type: "end",
        duration: 4,
        content: { kind: "text", text: "Thanks for watching" },
      },
    },
    audio: [
      { id: "voice-head", role: "head-voice", assetKey: "vh.mp3", startAt: 0.5, duration: 2 },
      { id: "voice-s1", role: "body-voice", assetKey: "v1.mp3", startAt: 5, duration: 3 },
      { id: "voice-s2", role: "body-voice", assetKey: "v2.mp3", startAt: 12, duration: 3 },
      { id: "music", role: "music", assetKey: "m.mp3", startAt: 0, duration: 28, volume: 0.3 },
    ],
    captions: { enabled: true, cues: [{ id: "c1", start: 5, end: 7, text: "Open the dashboard." }] },
  });
}

const line = (over: Partial<TimelineLanguageLine>): TimelineLanguageLine => ({
  id: "voice-s1",
  text: "Öffne das Dashboard.",
  startAt: 5,
  seconds: 7,
  clipKey: "lang/de-s1.mp3",
  clipSeconds: 2.5,
  ...over,
});

describe("on-screen text to translate", () => {
  it("lists card text, text bookends and callout labels with stable ids and limits", () => {
    const texts = screenTexts(demo(), de);
    expect(texts.map((t) => [t.id, t.kind, t.english])).toEqual([
      ["head:t1", "card", "How to use Acme"],
      ["end:text", "card", "Thanks for watching"],
      ["callout:f1", "callout", "Click New invoice"],
    ]);
    expect(texts[0]!.limit).toBe(Math.ceil([..."How to use Acme"].length * 1.3));
  });
  it("measures characters languages tighter, and never past the field's maximum", () => {
    expect(textLimit("Hello world", ja, 500)).toBe(Math.ceil(11 * 0.6));
    expect(textLimit("x".repeat(400), de, 280)).toBe(280);
    expect(textLimit("", de, 500)).toBe(1);
  });
});

describe("the language timeline", () => {
  it("swaps each voiced line's clip in and silences English voice it has no line for", () => {
    const out = languageTimeline(demo(), { code: "de", depth: "voice", lines: [line({})], texts: [] });
    const s1 = out.audio.find((t) => t.id === "voice-s1")!;
    expect(s1).toMatchObject({ assetKey: "lang/de-s1.mp3", startAt: 5, duration: 2.5, trimStart: 0, enabled: true });
    expect(out.audio.find((t) => t.id === "voice-s2")!.enabled).toBe(false);
    expect(out.audio.find((t) => t.id === "voice-head")!.enabled).toBe(false);
    expect(out.audio.find((t) => t.id === "music")).toEqual(demo().audio.find((t) => t.id === "music"));
  });
  it("disables a clip that would start at or past the end of a re-cut English", () => {
    const out = languageTimeline(demo(), { code: "de", depth: "voice", lines: [line({ startAt: 999 })], texts: [] });
    expect(out.audio.find((t) => t.id === "voice-s1")!.enabled).toBe(false);
  });
  it("replaces captions with the language's cues and keeps the caption style", () => {
    const base = demo();
    const out = languageTimeline(base, { code: "de", depth: "voice", lines: [line({})], texts: [] });
    expect(out.captions.style).toEqual(base.captions.style);
    expect(out.captions.enabled).toBe(true);
    expect(out.captions.cues.map((c) => c.text).join(" ")).toContain("Öffne");
    expect(out.captions.cues.every((c) => c.id.startsWith("de-"))).toBe(true);
  });
  it("translates cards and callouts only for the whole video, keeping English where there is no translation", () => {
    const texts: TranslatedText[] = [
      {
        id: "head:t1",
        kind: "card",
        english: "How to use Acme",
        text: "So nutzen Sie Acme",
        edited: false,
        runsLong: false,
      },
      {
        id: "callout:f1",
        kind: "callout",
        english: "Click New invoice",
        text: "Neue Rechnung klicken",
        edited: false,
        runsLong: false,
      },
      { id: "head:gone", kind: "card", english: "Deleted", text: "Gelöscht", edited: false, runsLong: false },
    ];
    const voice = languageTimeline(demo(), { code: "de", depth: "voice", lines: [line({})], texts });
    expect(voice.sections.head!.content).toEqual(demo().sections.head!.content);
    const video = languageTimeline(demo(), { code: "de", depth: "video", lines: [line({})], texts });
    const head = video.sections.head!.content as { kind: "card"; elements: { id: string; text?: string }[] };
    expect(head.elements[0]!.text).toBe("So nutzen Sie Acme");
    expect(video.sections.body.focus.find((f) => f.id === "f1")!.label).toBe("Neue Rechnung klicken");
    expect((video.sections.end!.content as { text: string }).text).toBe("Thanks for watching");
  });
  it("leaves the picture's layout and length alone", () => {
    const base = demo();
    const out = languageTimeline(base, { code: "de", depth: "video", lines: [line({})], texts: [] });
    expect(timelineDuration(out)).toBe(timelineDuration(base));
    expect(out.transitions).toEqual(base.transitions);
    expect(out.sections.body.focus.map((f) => [f.id, f.start, f.duration])).toEqual(
      base.sections.body.focus.map((f) => [f.id, f.start, f.duration]),
    );
  });
  it("numbers the cues and drops a line with no clip", () => {
    const cues = languageCues([line({}), line({ id: "voice-s2", clipKey: undefined, startAt: 12 })], "de");
    expect(cues.length).toBeGreaterThan(0);
    expect(cues[0]!.id).toBe("de-1");
    expect(cues.every((c) => c.start >= 5 && c.end <= 5 + 2.5 + 0.001)).toBe(true);
  });
});

describe("the words of a language's subtitles", () => {
  /** An alignment that speaks each character for 0.1 s, as the voice provider returns one. */
  const aligned = (text: string) => {
    const characters = [...text];
    return { characters, starts: characters.map((_, i) => i * 0.1), ends: characters.map((_, i) => (i + 1) * 0.1) };
  };
  const spoken = (text: string, code: string) =>
    languageCues([line({ text, seconds: 10, clipSeconds: 10, alignment: aligned(text) })], code);

  it("times each word from the voice, its words joined being the cue's text", () => {
    const [cue] = spoken("Öffne das Dashboard.", "de");
    expect(cue!.words!.map((w) => w.text)).toEqual(["Öffne ", "das ", "Dashboard."]);
    expect(cue!.words!.map((w) => w.text).join("")).toBe(cue!.text);
    // "das" starts at character 6 (5 + 0.6 on the video clock) and stays lit until "Dashboard" starts at 10.
    expect(cue!.words![1]).toMatchObject({ start: 5.6, end: 6 });
    expect(cue!.words!.slice(0, -1).every((w, i) => w.end === cue!.words![i + 1]!.start)).toBe(true);
  });

  it("splits Arabic at its spaces", () => {
    const [cue] = spoken("انقر على فاتورة جديدة.", "ar");
    expect(cue!.words!.map((w) => w.text)).toEqual(["انقر ", "على ", "فاتورة ", "جديدة."]);
  });

  it("splits Japanese, which does not space its words, without adding spaces", () => {
    const [cue] = spoken("新しい請求書をクリックします。", "ja");
    expect(cue!.words!.length).toBeGreaterThan(2);
    expect(cue!.words!.map((w) => w.text).join("")).toBe(cue!.text);
    expect(cue!.words!.every((w) => w.end > w.start)).toBe(true);
  });

  it("gives an opening mark to the word it opens, a closing one to the word it closes", () => {
    expect(spoken("Pulsa «Nueva factura» y ¿listo?", "es")[0]!.words!.map((w) => w.text)).toEqual([
      "Pulsa ",
      "«Nueva ",
      "factura» ",
      "y ",
      "¿listo?",
    ]);
  });

  it("takes the server's subtitles when it has them, and sets right to left for Arabic", () => {
    const cues = [{ id: "ar-1", start: 5, end: 7, text: "Veyso يفتح لوحة التحكم.", words: [] }];
    const out = languageTimeline(demo(), { code: "ar", depth: "voice", lines: [line({})], texts: [], cues });
    expect(out.captions.cues).toEqual(cues);
    expect(out.captions.direction).toBe("rtl");
    expect(
      languageTimeline(demo(), { code: "de", depth: "voice", lines: [line({})], texts: [] }).captions.direction,
    ).toBe("ltr");
  });

  it("spreads the words evenly over the clip when the voice gave no alignment", () => {
    const [cue] = languageCues([line({ text: "Öffne das Dashboard." })], "de");
    expect(cue!.words!.map((w) => w.text)).toEqual(["Öffne ", "das ", "Dashboard."]);
    expect(cue!.words![0]!.start).toBe(5);
  });
});

describe("what a stored screen text can hold", () => {
  it("is its field's maximum: a text bookend 600, a card element 500, a callout label 280", () => {
    expect(screenTextMaximum({ id: "head:text", kind: "card" })).toBe(600);
    expect(screenTextMaximum({ id: "end:text", kind: "card" })).toBe(600);
    expect(screenTextMaximum({ id: "head:t1", kind: "card" })).toBe(500);
    expect(screenTextMaximum({ id: "callout:f1", kind: "callout" })).toBe(280);
  });
});

describe("a made language whose update did not finish", () => {
  it("is a demo language with its voice and no MP4 of its own, as well as one with an MP4", () => {
    expect(failedUpdate({ status: "translating", videoKey: null, audioKey: "lang/de.mp3" })).toMatchObject({
      sourceFingerprint: SUPERSEDED_SOURCE,
    });
    expect(failedUpdate({ status: "voicing", videoKey: "lang/de.mp4", audioKey: null })).not.toBeNull();
    expect(failedUpdate({ status: "voicing", videoKey: null, audioKey: null })).toBeNull();
    expect(failedUpdate({ status: "voicing", videoKey: null })).toBeNull();
  });

  it("goes back to the version it kept: its voiced lines, texts, depth and fingerprint", () => {
    const ready = {
      status: "ready",
      videoKey: null,
      audioKey: "lang/de.mp3",
      lines: [{ id: "a", english: "Hi.", text: "Hallo.", clipKey: "lang/a.mp3" }],
      texts: [],
      depth: "voice",
      sourceFingerprint: "0123456789abcdef",
    };
    const made = madeVersionOf(ready)!;
    expect(made).toEqual({
      lines: ready.lines,
      texts: [],
      depth: "voice",
      sourceFingerprint: "0123456789abcdef",
    });
    // Stored and read back as JSON.
    const stored = JSON.parse(JSON.stringify(made)) as unknown;
    expect(readMadeVersion(stored)).toEqual(made);
    expect(failedUpdate({ status: "voicing", videoKey: null, audioKey: "lang/de.mp3", made: stored })).toEqual({
      error: UPDATE_ERROR,
      ...made,
    });
  });

  it("keeps nothing of a language that was never made, or is a draft in review or failed", () => {
    const row = {
      videoKey: null,
      audioKey: "lang/de.mp3",
      lines: [],
      texts: [],
      depth: "voice",
      sourceFingerprint: "f",
    };
    expect(madeVersionOf({ ...row, status: "review" })).toBeUndefined();
    expect(madeVersionOf({ ...row, status: "failed" })).toBeUndefined();
    expect(madeVersionOf({ ...row, status: "ready", audioKey: null })).toBeUndefined();
    expect(readMadeVersion(null)).toBeNull();
    expect(readMadeVersion({ lines: "x", texts: [], sourceFingerprint: "f" })).toBeNull();
    expect(readMadeVersion({ lines: [], texts: [], sourceFingerprint: "" })).toBeNull();
  });
});

describe("whether a language has been made", () => {
  it("is made with its MP4 or, for a demo, with its voice alone", () => {
    expect(languageIsMade({ videoKey: "lang/de.mp4", audioKey: null })).toBe(true);
    expect(languageIsMade({ videoKey: null, audioKey: "lang/de.mp3" })).toBe(true);
    expect(languageIsMade({ videoKey: null, audioKey: null })).toBe(false);
    expect(languageIsMade({ videoKey: null })).toBe(false);
  });
});

describe("reading stored screen texts", () => {
  it("keeps only well-formed entries, in order", () => {
    const good = { id: "head:t1", kind: "card", english: "Hi", text: "Hallo", edited: true, runsLong: false };
    expect(
      readTexts([
        good,
        { ...good, id: 3 },
        { ...good, kind: "banner" },
        { ...good, id: "callout:f1", kind: "callout", text: undefined },
        null,
        { id: "callout:f1", kind: "callout", english: "Go", text: "Los" },
      ]),
    ).toEqual([
      good,
      { id: "callout:f1", kind: "callout", english: "Go", text: "Los", edited: false, runsLong: false },
    ]);
    expect(readTexts("nope")).toEqual([]);
  });
});
