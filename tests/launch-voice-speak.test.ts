import { describe, expect, it, vi } from "vitest";
import { speechMarkup, type Alignment } from "@veyso/core";
import { speakLaunchScript } from "../apps/worker/src/launch-voice.js";

const script = "Reports take weeks.\n\nMeet dashrendr.";
function alignmentOf(text: string): Alignment {
  const sent = [...speechMarkup(text)];
  return { characters: sent, starts: sent.map((_, i) => i * 0.05), ends: sent.map((_, i) => (i + 1) * 0.05) };
}
const audio = new Uint8Array([1, 2, 3]);

describe("speaking a launch script", () => {
  it("returns the audio and its timeline from the timed call", async () => {
    const voice = {
      generateTimedSpeech: vi.fn(async () => ({
        audio,
        contentType: "audio/mpeg" as const,
        extension: "mp3" as const,
        alignment: alignmentOf(script),
      })),
      generateSpeech: vi.fn(),
    };
    const spoken = await speakLaunchScript(voice, script, "eleven_v4", "voice-1");
    expect(voice.generateTimedSpeech).toHaveBeenCalledWith({
      text: script,
      voiceId: "voice-1",
      languageCode: "en",
      model: "eleven_v4",
    });
    expect(voice.generateSpeech).not.toHaveBeenCalled();
    expect(spoken.timeline?.sentences.map((one) => one.text)).toEqual(["Reports take weeks.", "Meet dashrendr."]);
  });

  it("is voiced without a timeline when the provider gives no alignment", async () => {
    const voice = {
      generateTimedSpeech: vi.fn(async () => ({
        audio,
        contentType: "audio/mpeg" as const,
        extension: "mp3" as const,
        alignment: null,
      })),
      generateSpeech: vi.fn(),
    };
    const spoken = await speakLaunchScript(voice, script, "eleven_v4");
    expect(spoken.audio).toBe(audio);
    expect(spoken.timeline).toBeNull();
  });

  it("falls back to the plain call when the timed one fails, so the film is never silent for it", async () => {
    const voice = {
      generateTimedSpeech: vi.fn(async () => {
        throw new Error("with-timestamps unavailable");
      }),
      generateSpeech: vi.fn(async () => ({ audio, contentType: "audio/mpeg", extension: "mp3" })),
    };
    const spoken = await speakLaunchScript(voice, script, "eleven_v4");
    expect(voice.generateSpeech).toHaveBeenCalledWith({ text: script });
    expect(spoken).toEqual({ audio, extension: "mp3", timeline: null });
  });

  it("does not hide a failure of the plain call too", async () => {
    const voice = {
      generateTimedSpeech: vi.fn(async () => {
        throw new Error("down");
      }),
      generateSpeech: vi.fn(async () => {
        throw new Error("still down");
      }),
    };
    await expect(speakLaunchScript(voice, script, "eleven_v4")).rejects.toThrow("still down");
  });

  it("warns, naming the project, when the voice is made without a timeline", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const untimed = {
        generateTimedSpeech: vi.fn(async () => ({
          audio,
          contentType: "audio/mpeg" as const,
          extension: "mp3" as const,
          alignment: null,
        })),
        generateSpeech: vi.fn(),
      };
      await speakLaunchScript(untimed, script, "eleven_v4", undefined, "project-7");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("project-7"));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("no timeline"));

      warn.mockClear();
      const failing = {
        generateTimedSpeech: vi.fn(async () => {
          throw new Error("with-timestamps unavailable");
        }),
        generateSpeech: vi.fn(async () => ({ audio, contentType: "audio/mpeg", extension: "mp3" })),
      };
      await speakLaunchScript(failing, script, "eleven_v4", undefined, "project-7");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/project-7.*timed voice failed/));

      warn.mockClear();
      const timed = {
        generateTimedSpeech: vi.fn(async () => ({
          audio,
          contentType: "audio/mpeg" as const,
          extension: "mp3" as const,
          alignment: alignmentOf(script),
        })),
        generateSpeech: vi.fn(),
      };
      await speakLaunchScript(timed, script, "eleven_v4", undefined, "project-7");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
