import { describe, expect, it } from "vitest";
import { hasUsableSpeech, speechReport, type TranscriptSegment } from "@veyso/core";
import { scriptSystemPrompt, SCREEN_SCRIPT_SYSTEM_PROMPT, SCRIPT_SYSTEM_PROMPT } from "@veyso/providers";

/**
 * Telling a silent recording from a narrated one.
 *
 * Whisper does not return nothing for a silent track. It returns confident
 * nonsense — on a real 6:33 screen recording with no commentary it produced
 * eleven segments of Chinese, the same two characters seven times over, ten
 * seconds of "speech" spread across the whole recording.
 *
 * Every step downstream then took the wrong branch: the script was written from
 * "rewrite this transcript" instead of "write from what is on screen", and the
 * cut treated 383 of 393 seconds as removable silence and removed nearly all of
 * it. The recording came back as 35 seconds of narration describing footage the
 * model had never seen.
 *
 * The decision that caused it was `segments.length > 0`.
 */

/** The real transcript, from project 3b80b7cd. */
const HALLUCINATED: TranscriptSegment[] = [
  { start: 27.4, end: 27.6, text: "剛才開始校 yap" },
  { start: 27.6, end: 27.6, text: "儲備" },
  { start: 27.6, end: 27.7, text: "垃圾" },
  { start: 319.7, end: 321.1, text: "補充補充" },
  { start: 321.1, end: 321.1, text: "補充補充" },
  { start: 324.1, end: 325.5, text: "補充補充" },
  { start: 351.8, end: 353.2, text: "補充補充" },
  { start: 354.0, end: 355.4, text: "補充補充" },
  { start: 381.7, end: 383.1, text: "補充補充" },
  { start: 383.9, end: 385.3, text: "補充補充" },
  { start: 392.2, end: 393.6, text: "補充補充" },
];

/** Somebody actually talking over a demo: continuous, varied, most of the take. */
const NARRATED: TranscriptSegment[] = Array.from({ length: 30 }, (_, i) => ({
  start: i * 12,
  end: i * 12 + 10,
  text: `This is line ${i + 1}, where we open the ${["dashboard", "editor", "export tab"][i % 3]}.`,
}));

describe("a recording with no commentary on it", () => {
  it("is not called spoken just because the transcriber returned rows", () => {
    expect(hasUsableSpeech(HALLUCINATED, 393.6)).toBe(false);
  });

  it("still recognises a recording somebody actually narrated", () => {
    expect(hasUsableSpeech(NARRATED, 393.6)).toBe(true);
  });

  it("reports why, in the numbers that show it", () => {
    const report = speechReport(HALLUCINATED, 393.6);
    expect(report.spokenSeconds).toBeCloseTo(10.1, 1);
    expect(report.coverage).toBeLessThan(0.05);
    // The same two characters seven times is the signature, not the content.
    expect(report.repeatedFraction).toBeGreaterThan(0.5);
    expect(report.verdict).toBe("silent");
  });

  it("calls a genuinely empty transcript silent too", () => {
    expect(hasUsableSpeech([], 393.6)).toBe(false);
    expect(speechReport([], 393.6).verdict).toBe("silent");
  });

  it("does not punish a short recording for being short", () => {
    // Ten seconds of speech in a twenty second clip is a narrated clip.
    const brief: TranscriptSegment[] = [
      { start: 1, end: 6, text: "Open the dashboard and press New project." },
      { start: 8, end: 13, text: "Give it a name, then drop the recording in." },
    ];
    expect(hasUsableSpeech(brief, 20)).toBe(true);
  });

  it("sends a silent recording to the prompt written for one", () => {
    const input = {
      projectName: "Veyso",
      transcript: { text: "", segments: HALLUCINATED },
      durationSeconds: 393.6,
    } as Parameters<typeof scriptSystemPrompt>[0];
    expect(scriptSystemPrompt(input)).toBe(SCREEN_SCRIPT_SYSTEM_PROMPT);
  });

  it("still sends a narrated recording to the rewrite prompt", () => {
    const input = {
      projectName: "Veyso",
      transcript: { text: "", segments: NARRATED },
      durationSeconds: 393.6,
    } as Parameters<typeof scriptSystemPrompt>[0];
    expect(scriptSystemPrompt(input)).toBe(SCRIPT_SYSTEM_PROMPT);
  });
});
