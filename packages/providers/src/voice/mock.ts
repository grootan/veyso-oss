import { spokenText } from "@veyso/core";
import type { GeneratedAudio, VoiceInput, VoiceProvider } from "@veyso/core";

/** Words per second used to size the silent placeholder clip. */
const WORDS_PER_SECOND = 2.6;

/**
 * Emits a valid, silent WAV whose length matches how long the text would take to
 * read. That keeps timeline maths honest in tests without calling a paid API.
 */
export class MockVoiceProvider implements VoiceProvider {
  readonly name = "mock";

  async generateSpeech(input: VoiceInput): Promise<GeneratedAudio> {
    const words = spokenText(input.text).split(/\s+/).filter(Boolean).length;
    const seconds = Math.max(1, Math.round((words / WORDS_PER_SECOND) * 100) / 100);
    return { audio: silentWav(seconds), contentType: "audio/wav", extension: "wav" };
  }
}

export function silentWav(seconds: number, sampleRate = 22050): Uint8Array {
  const frames = Math.max(1, Math.round(seconds * sampleRate));
  const dataBytes = frames * 2; // 16-bit mono
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  // Sample data stays zeroed: silence.

  return new Uint8Array(buffer);
}
