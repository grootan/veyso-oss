import { describe, expect, it } from "vitest";
import {
  demoFingerprint,
  demoSourceLines,
  demoTexts,
  languageByCode,
  languageFilename,
  launchFingerprint,
  launchSourceLines,
  masterFingerprintOf,
  masterKeyPrefix,
  sourceLanguageOf,
  timelineDuration,
  timelineSchema,
  type Timeline,
} from "@veyso/core";
import { toLanguageView, uniqueName } from "../apps/api/src/routes/languages.js";

const track = (id: string, role: string, startAt: number, duration: number, extra: Record<string, unknown> = {}) => ({
  id,
  role,
  assetKey: `${id}.mp3`,
  startAt,
  duration,
  ...extra,
});

/** A thirty-second recording with three body lines, the recording's own sound and music. */
function demo(audio: Record<string, unknown>[] = []): Timeline {
  return timelineSchema.parse({
    sections: { body: { id: "body", type: "body", assetKey: "recording.mp4", duration: 30 } },
    audio,
    captions: { enabled: true },
  });
}

describe("a product demo's source lines", () => {
  const timeline = demo([
    track("voice-b", "body-voice", 12, 4),
    track("voice-a", "body-voice", 2, 5),
    track("voice-c", "body-voice", 20, 3),
    track("original", "original", 0, 30, { enabled: false }),
    track("music", "music", 0, 30),
  ]);
  const texts = { "voice-a": "First line.", "voice-b": "Second line.", "voice-c": "Third line." };

  it("orders the voices by when they start and gives each until the next one", () => {
    const lines = demoSourceLines(timeline, texts);
    expect(lines.map((line) => line.id)).toEqual(["voice-a", "voice-b", "voice-c"]);
    expect(lines[0]).toEqual({ id: "voice-a", english: "First line.", startAt: 2, seconds: 10 });
    expect(lines[1].seconds).toBe(8);
  });

  it("gives the last line until the video ends", () => {
    const lines = demoSourceLines(timeline, texts);
    expect(timelineDuration(timeline)).toBeCloseTo(30);
    expect(lines[2].seconds).toBeCloseTo(10);
  });

  it("skips a voice with no text, which still ends the line before it", () => {
    const lines = demoSourceLines(timeline, { "voice-a": "First line.", "voice-c": "  " });
    expect(lines).toEqual([{ id: "voice-a", english: "First line.", startAt: 2, seconds: 10 }]);
  });

  it("ignores silenced voices, voices with no file, and every other track", () => {
    const quiet = demo([
      track("voice-a", "body-voice", 2, 5, { enabled: false }),
      { id: "voice-b", role: "body-voice", startAt: 8, duration: 2 },
      track("music", "music", 0, 30),
    ]);
    expect(demoSourceLines(quiet, { "voice-a": "A.", "voice-b": "B.", music: "never" })).toEqual([]);
  });

  it("reads a body line from its scene and a card's from the voice the timeline plays", () => {
    const withCards = demo([track("voice-head", "head-voice", 0, 2), track("voice-end", "end-voice", 26, 3)]);
    const at = (n: number) => new Date(2026, 0, n);
    const texts = demoTexts({
      timeline: withCards,
      scenes: [{ id: "s1", script: "Open the dashboard." }],
      bookends: [
        { bookend: "head", text: "Played head.", assetKey: "voice-head.mp3", createdAt: at(1) },
        { bookend: "head", text: "Newer, not played.", assetKey: "other.mp3", createdAt: at(2) },
        { bookend: "end", text: "Thanks.", assetKey: null, createdAt: at(1) },
      ],
    });
    expect(texts).toEqual({ "voice-s1": "Open the dashboard.", "voice-head": "Played head.", "voice-end": "Thanks." });
  });

  it("leaves out inline pause markers, so a pause is not translated or subtitled", () => {
    const withCards = demo([track("voice-head", "head-voice", 0, 2)]);
    const texts = (script: string, head: string) =>
      demoTexts({
        timeline: withCards,
        scenes: [{ id: "a", script }],
        bookends: [{ bookend: "head", text: head, assetKey: "voice-head.mp3", createdAt: new Date(2026, 0, 1) }],
      });
    const paused = texts("Open the dashboard [1.5s] and send it.", "Meet [2s]Acme.");
    expect(paused).toEqual({ "voice-a": "Open the dashboard and send it.", "voice-head": "Meet Acme." });
  });
});

describe("a launch video's source lines", () => {
  it("shares the film between sentences in proportion to their length", () => {
    const lines = launchSourceLines("Ship it. Ship it faster!", 10);
    expect(lines.map((line) => line.english)).toEqual(["Ship it.", "Ship it faster!"]);
    expect(lines.map((line) => line.id)).toEqual(["s1", "s2"]);
    expect(lines[0].seconds).toBeCloseTo((10 * 8) / 23);
    expect(lines[1].startAt).toBeCloseTo(lines[0].seconds);
    expect(lines[0].seconds + lines[1].seconds).toBeCloseTo(10);
  });

  it("splits on Arabic and Japanese sentence marks, and not inside a number", () => {
    expect(launchSourceLines("هل أنت مستعد؟ ابدأ الآن.", 6).map((line) => line.english)).toEqual([
      "هل أنت مستعد؟",
      "ابدأ الآن.",
    ]);
    expect(launchSourceLines("準備はいいですか？今すぐ始めよう。", 6).map((line) => line.english)).toEqual([
      "準備はいいですか？",
      "今すぐ始めよう。",
    ]);
    expect(launchSourceLines("Version 2.5 is out. Try it.", 4)).toHaveLength(2);
  });
});

describe("fingerprints and the master", () => {
  it("fingerprints a stored timeline and its parsed copy the same, and changes with the English", () => {
    const timeline = demo([track("voice-a", "body-voice", 2, 5)]);
    const stored = JSON.parse(JSON.stringify(timeline)) as Timeline;
    delete (stored as Partial<Timeline>).fonts;
    expect(demoFingerprint(stored)).toBe(demoFingerprint(timeline));
    expect(demoFingerprint(demo([track("voice-a", "body-voice", 3, 5)]))).not.toBe(demoFingerprint(timeline));
    expect(launchFingerprint({ script: "A.", videoKey: "v.mp4" })).not.toBe(
      launchFingerprint({ script: "B.", videoKey: "v.mp4" }),
    );
  });

  it("keeps the master's fingerprint in its key", () => {
    expect(masterFingerprintOf(`${masterKeyPrefix("0123456789abcdef")}/x-master.mp4`)).toBe("0123456789abcdef");
    expect(masterFingerprintOf("renders/x.mp4")).toBeNull();
  });
});

describe("names and the source language", () => {
  it("names files with the English language name", () => {
    expect(languageFilename("Acme demo", languageByCode("ar")!, "mp4")).toBe("Acme-demo-Arabic.mp4");
    expect(languageFilename("Acme demo", languageByCode("ja")!, "vtt")).toBe("Acme-demo-Japanese.vtt");
  });

  it("reads the transcript's language as a code or a name, else English", () => {
    expect(sourceLanguageOf("de")).toBe("de");
    expect(sourceLanguageOf("German")).toBe("de");
    expect(sourceLanguageOf("pt-BR")).toBe("en");
    expect(sourceLanguageOf(null)).toBe("en");
  });
});

describe("a language as the page shows it", () => {
  const row = {
    language: "de",
    status: "ready",
    sourceFingerprint: "aaaa",
    error: null,
    lines: [
      { id: "s1", english: "Hi.", text: "Hallo.", budget: 3, startAt: 0, seconds: 2, runsLong: true },
      { id: "s2", english: "Bye.", text: "Tschüss.", budget: 3, startAt: 2, seconds: 2, runsLong: false },
      { nonsense: true },
    ],
    videoKey: "renders/de.mp4",
    audioKey: null,
    vttKey: "subs/de.vtt",
    srtKey: null,
    scriptKey: null,
    depth: "voice",
    texts: [],
    updatedAt: new Date("2026-10-14T10:00:00.000Z"),
  };

  it("counts long lines and links the files", () => {
    const view = toLanguageView(row, "aaaa");
    expect(view).toMatchObject({ code: "de", name: "German", nativeName: "Deutsch", outOfDate: false });
    // Its revision: what a browser export says it was rendered from.
    expect(view.revision).toBe("2026-10-14T10:00:00.000Z");
    expect(view.runsLong).toBe(1);
    expect(view.lines).toHaveLength(2);
    expect(view.downloads).toEqual({ video: "/assets/renders/de.mp4?download", vtt: "/assets/subs/de.vtt?download" });
  });

  it("says when a language is out of date", () => {
    expect(toLanguageView(row, "bbbb")).toMatchObject({ outOfDate: true });
    expect(toLanguageView(row, "aaaa")).toMatchObject({ outOfDate: false });
  });

  it("says its depth, its words on screen, and its subtitles from the voiced lines", () => {
    const voiced = {
      ...row,
      depth: "video",
      texts: [
        { id: "head:t1", kind: "card", english: "Hi there", text: "Hallo", edited: true, runsLong: false },
        { id: "broken" },
      ],
      lines: [
        { ...row.lines[0], clipKey: "lang-x/s1.mp3", clipSeconds: 1.5, alignment: { nonsense: true } },
        row.lines[1],
      ],
    };
    const view = toLanguageView(voiced, "aaaa");
    expect(view).toMatchObject({ depth: "video", wholeVideo: true });
    expect(view.texts).toEqual([
      { id: "head:t1", kind: "card", english: "Hi there", text: "Hallo", edited: true, runsLong: false },
    ]);
    expect(view.lines[0]).toMatchObject({ clipKey: "lang-x/s1.mp3", clipSeconds: 1.5 });
    expect(view.lines[0]).not.toHaveProperty("alignment");
    expect(view.lines[1]).not.toHaveProperty("clipKey");
    expect(view.lines[1]).not.toHaveProperty("clipSeconds");
    // Only a voiced line is a subtitle, timed by its clip.
    expect(view.cues).toMatchObject([{ id: "de-1", start: 0, end: 1.5, text: "Hallo." }]);
    // The word is timed by its letters; the full stop rides with it.
    expect(view.cues[0]!.words).toEqual([{ start: 0, end: 1.25, text: "Hallo." }]);

    // A well-formed alignment times each word from the voice, in the cues rather than the lines.
    const alignment = {
      characters: [..."Hallo."],
      starts: [0, 0.1, 0.2, 0.3, 0.4, 0.5],
      ends: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6],
    };
    const timed = toLanguageView({ ...voiced, lines: [{ ...voiced.lines[0], alignment }] }, "aaaa");
    expect(timed.lines[0]).not.toHaveProperty("alignment");
    expect(timed.cues[0]!.words).toEqual([{ start: 0, end: 0.5, text: "Hallo." }]);

    const hindi = toLanguageView({ ...row, language: "hi", depth: "bogus" }, "aaaa");
    expect(hindi).toMatchObject({ depth: "voice", wholeVideo: false, texts: [], cues: [] });
  });

  it("says why a ready language's revoice did not finish", () => {
    expect(toLanguageView({ ...row, error: "not voiced" }, "aaaa").error).toBe("not voiced");
  });

  describe("a language being made carries its progress", () => {
    const making = (status: string) => ({ ...row, status });

    it("shows its job's step, progress and time left", () => {
      const view = toLanguageView(making("voicing"), null, {
        step: "voicing",
        progress: 0.4,
        eta: { kind: "estimate", seconds: 90 },
      });
      expect(view).toMatchObject({ step: "voicing", progress: 0.4, eta: { kind: "estimate", seconds: 90 } });
    });

    it("starts at nothing before its job has reported", () => {
      expect(toLanguageView(making("translating"), null)).toMatchObject({ progress: 0, step: null, eta: null });
    });

    it("names the job making it, so the page and the jobs menu count down as one", () => {
      expect(toLanguageView({ ...making("voicing"), jobId: "job-1" }, null).jobId).toBe("job-1");
      expect(toLanguageView({ ...making("ready"), jobId: "job-1" }, null).jobId).toBeNull();
    });

    it("has no progress once ready", () => {
      const view = toLanguageView(making("ready"), null, {
        step: "storing",
        progress: 1,
        eta: { kind: "estimate", seconds: 0 },
      });
      expect(view).toMatchObject({ progress: null, step: null, eta: null });
    });
  });
});

describe("names in the zip", () => {
  it("suffixes a name already taken rather than dropping the file", () => {
    const taken = new Set<string>();
    expect(uniqueName("Acme-German.mp4", taken)).toBe("Acme-German.mp4");
    expect(uniqueName("Acme-German.mp4", taken)).toBe("Acme-German-2.mp4");
    expect(uniqueName("Acme-German.mp4", taken)).toBe("Acme-German-3.mp4");
  });
});
