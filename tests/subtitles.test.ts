import { describe, expect, it } from "vitest";
import { cuesFromLines, toSrt, toWebVtt } from "@veyso/core";

const align = (text: string, perChar = 0.1) => ({
  characters: [...text],
  starts: [...text].map((_, i) => i * perChar),
  ends: [...text].map((_, i) => (i + 1) * perChar),
});

describe("subtitle cues", () => {
  it("splits a line into sentences at their spoken times", () => {
    const text = "Hallo. Wie geht's?";
    const cues = cuesFromLines([{ text, startAt: 10, duration: 2, alignment: align(text) }]);
    expect(cues.map((c) => c.text)).toEqual(["Hallo.", "Wie geht's?"]);
    expect(cues[0].start).toBeCloseTo(10);
    expect(cues[1].start).toBeGreaterThan(cues[0].end - 1e-9);
  });
  it("keeps a line without timings whole", () => {
    expect(cuesFromLines([{ text: "مرحبا بكم", startAt: 1, duration: 2 }])).toMatchObject([
      { start: 1, end: 3, text: "مرحبا بكم" },
    ]);
  });
  it("writes WebVTT and SRT, Arabic intact", () => {
    const cues = [{ start: 62.345, end: 64, text: "مرحبا بكم" }];
    expect(toWebVtt(cues)).toBe("WEBVTT\n\n00:01:02.345 --> 00:01:04.000\nمرحبا بكم\n");
    expect(toSrt(cues)).toBe("1\n00:01:02,345 --> 00:01:04,000\nمرحبا بكم\n");
  });

  it("splits on CJK, Arabic and Devanagari sentence marks", () => {
    for (const [text, expected] of [
      ["こんにちは。元気？はい！", ["こんにちは。", "元気？", "はい！"]],
      ["كيف حالك؟ بخير.", ["كيف حالك؟", "بخير."]],
      ["नमस्ते। आप कैसे हैं।", ["नमस्ते।", "आप कैसे हैं।"]],
    ] as const) {
      const cues = cuesFromLines([{ text, startAt: 0, duration: 5, alignment: align(text) }]);
      expect(cues.map((c) => c.text)).toEqual(expected);
    }
  });

  it("does not split inside numbers", () => {
    const text = "Pay 3.5 euros now.";
    const cues = cuesFromLines([{ text, startAt: 0, duration: 2, alignment: align(text) }]);
    expect(cues.map((c) => c.text)).toEqual([text]);
  });

  it("offsets alignment times by startAt and trims cue text", () => {
    const text = "One. Two.";
    const [a, b] = cuesFromLines([{ text, startAt: 5, duration: 1, alignment: align(text) }]);
    expect(a).toMatchObject({ start: 5, end: expect.closeTo(5.4), text: "One." });
    expect(b.start).toBeCloseTo(5.5);
    expect(b.text).toBe("Two.");
  });

  it("sorts cues and clamps ends to the next start", () => {
    const cues = cuesFromLines([
      { text: "Second", startAt: 3, duration: 2 },
      { text: "First", startAt: 0, duration: 4 },
    ]);
    expect(cues).toMatchObject([
      { start: 0, end: 3, text: "First" },
      { start: 3, end: 5, text: "Second" },
    ]);
  });

  it("times each word of a cue, and drops the words of a cue folded into the next", () => {
    const [cue] = cuesFromLines([{ text: "Open the dashboard.", startAt: 2, duration: 1.9 }]);
    expect(cue.words?.map((w) => w.text).join("")).toBe(cue.text);
    expect(cue.words?.[0]).toMatchObject({ start: 2, text: "Open " });
    // Too short to stand alone and overlapped by the next: its text is folded, its word times are not.
    const folded = cuesFromLines([
      { text: "Hi", startAt: 1, duration: 0.05 },
      { text: "there", startAt: 1, duration: 1 },
    ]);
    expect(folded.map((c) => c.text)).toEqual(["Hi there"]);
    expect(folded[0].words).toBeUndefined();
  });

  it("never makes empty cues", () => {
    const cues = cuesFromLines([
      { text: "   ", startAt: 0, duration: 1 },
      { text: "Hi", startAt: 1, duration: 1 },
    ]);
    expect(cues.map((c) => c.text)).toEqual(["Hi"]);
  });

  it("gives very short cues at least 0.3 s when there is room", () => {
    const [cue] = cuesFromLines([{ text: "Hi", startAt: 0, duration: 0.1 }]);
    expect(cue.end - cue.start).toBeCloseTo(0.3);
  });

  it("splits a long sentence at the nearest space", () => {
    const text = "one two three four five six seven eight nine ten eleven twelve";
    const cues = cuesFromLines([{ text, startAt: 0, duration: 12, alignment: align(text, 0.2) }], 7);
    expect(cues.length).toBe(2);
    expect(cues.map((c) => c.text).join(" ")).toBe(text);
    for (const c of cues) {
      expect(c.end - c.start).toBeLessThanOrEqual(7);
      expect(c.text).toBe(c.text.trim());
    }
  });

  it("splits a Thai line without marks at spaces", () => {
    const text = "สวัสดีครับ ยินดีต้อนรับ สู่การสาธิต ขอบคุณมากครับ";
    const cues = cuesFromLines([{ text, startAt: 0, duration: 10, alignment: align(text, 0.2) }], 4);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues.map((c) => c.text).join(" ")).toBe(text);
    for (const c of cues) expect(c.end - c.start).toBeLessThanOrEqual(4 + 1e-9);
  });

  it("splits a long space-free line at the nearest character", () => {
    const text = "これは長い文章でスペースがありませんがきちんと分割されます";
    const cues = cuesFromLines([{ text, startAt: 0, duration: 10, alignment: align(text, 0.3) }], 4);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues.map((c) => c.text).join("")).toBe(text);
    for (const c of cues) expect(c.end - c.start).toBeLessThanOrEqual(4 + 1e-9);
  });

  it("splits a long line without alignment too", () => {
    const text = "alpha beta gamma delta epsilon zeta eta theta";
    const cues = cuesFromLines([{ text, startAt: 2, duration: 14 }], 7);
    expect(cues.length).toBe(2);
    expect(cues[0].start).toBe(2);
    expect(cues[1].end).toBeCloseTo(16);
  });

  it("numbers SRT cues from 1 and separates them with a blank line", () => {
    const cues = [
      { start: 0, end: 1, text: "A" },
      { start: 1, end: 2.5, text: "B" },
    ];
    expect(toSrt(cues)).toBe("1\n00:00:00,000 --> 00:00:01,000\nA\n\n2\n00:00:01,000 --> 00:00:02,500\nB\n");
    expect(toWebVtt(cues)).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nA\n\n00:00:01.000 --> 00:00:02.500\nB\n");
  });

  it("keeps every sentence's words when all timings are zero", () => {
    const text = "One. Two. Three.";
    const zero = { characters: [...text], starts: [...text].map(() => 0), ends: [...text].map(() => 0) };
    const cues = cuesFromLines([{ text, startAt: 4, duration: 1, alignment: zero }]);
    expect(cues.map((c) => c.text).join(" ")).toBe(text);
    for (const c of cues) expect(c.end).toBeGreaterThan(c.start);
  });

  it("keeps both texts when two lines start together", () => {
    const cues = cuesFromLines([
      { text: "First", startAt: 1, duration: 2 },
      { text: "Second", startAt: 1, duration: 2 },
    ]);
    const all = cues.map((c) => c.text).join(" ");
    expect(all).toContain("First");
    expect(all).toContain("Second");
  });

  it("makes cue text safe for subtitle files", () => {
    const cues = cuesFromLines([{ text: "a\n\nb  c --> d <x & y", startAt: 0, duration: 2 }]);
    expect(cues).toHaveLength(1);
    expect(cues[0].text).toBe("a b c -> d <x & y");
    expect(toWebVtt(cues)).toContain("a b c -> d &lt;x &amp; y\n");
    expect(toSrt(cues)).toContain("a b c -> d <x & y\n");
  });

  it("treats non-finite times as zero", () => {
    const cues = cuesFromLines([{ text: "Hi", startAt: Number.NaN, duration: Number.POSITIVE_INFINITY }]);
    expect(cues[0].start).toBe(0);
    expect(Number.isFinite(cues[0].end)).toBe(true);
  });

  it("formats hours and carries rounded milliseconds", () => {
    const cues = [{ start: 3600, end: 1.9996 + 3600, text: "x" }];
    expect(toWebVtt(cues)).toContain("01:00:00.000 --> 01:00:02.000");
    expect(toSrt(cues)).toContain("01:00:00,000 --> 01:00:02,000");
  });

  it("never starts a cue on a combining mark", () => {
    const text = "कि".repeat(20);
    const cues = cuesFromLines([{ text, startAt: 0, duration: 10, alignment: align(text, 0.25) }], 3);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues.map((c) => c.text).join("")).toBe(text);
    for (const c of cues) expect(c.text.startsWith("ि")).toBe(false);
  });
});
