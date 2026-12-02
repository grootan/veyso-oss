import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@veyso/core";
import { ElevenLabsVoiceProvider } from "../packages/providers/src/voice/elevenlabs.js";

const alignment = {
  characters: ["H", "i"],
  character_start_times_seconds: [0, 0.1],
  character_end_times_seconds: [0.1, 0.2],
};

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const stub = (response: Response) => {
  const fn = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fn);
  return fn;
};
const provider = () => new ElevenLabsVoiceProvider("key", "voice1");
const input = { text: "Hi", languageCode: "de-DE", model: "eleven_v3" };

afterEach(() => vi.unstubAllGlobals());

describe("generateTimedSpeech", () => {
  it("calls the with-timestamps endpoint with language and model", async () => {
    const fn = stub(ok({ audio_base64: Buffer.from("abc").toString("base64"), alignment }));
    await provider().generateTimedSpeech(input);
    const [url, init] = fn.mock.calls[0];
    expect(new URL(url).pathname).toBe("/v1/text-to-speech/voice1/with-timestamps");
    const body = JSON.parse(init.body);
    expect(body.language_code).toBe("de");
    expect(body.model_id).toBe("eleven_v3");
    expect(body.voice_settings).toEqual({ stability: 0.45, similarity_boost: 0.8 });
  });

  it("decodes the audio and maps the alignment", async () => {
    stub(ok({ audio_base64: Buffer.from("abc").toString("base64"), alignment }));
    const out = await provider().generateTimedSpeech(input);
    expect(Array.from(out.audio)).toEqual([97, 98, 99]);
    expect(out.contentType).toBe("audio/mpeg");
    expect(out.extension).toBe("mp3");
    expect(out.alignment).toEqual({ characters: ["H", "i"], starts: [0, 0.1], ends: [0.1, 0.2] });
  });

  it("falls back to normalized_alignment, and yields null when absent or inconsistent", async () => {
    const b64 = Buffer.from("abc").toString("base64");
    stub(ok({ audio_base64: b64, alignment: null, normalized_alignment: alignment }));
    expect((await provider().generateTimedSpeech(input)).alignment?.characters).toEqual(["H", "i"]);
    stub(ok({ audio_base64: b64, alignment: null }));
    expect((await provider().generateTimedSpeech(input)).alignment).toBeNull();
    stub(ok({ audio_base64: b64, alignment: { ...alignment, character_end_times_seconds: [0.1] } }));
    expect((await provider().generateTimedSpeech(input)).alignment).toBeNull();
  });

  it("marks 429 retryable and 400 not", async () => {
    stub(new Response("{}", { status: 429 }));
    await expect(provider().generateTimedSpeech(input)).rejects.toMatchObject({ retryable: true });
    stub(new Response("{}", { status: 400 }));
    const err = await provider()
      .generateTimedSpeech(input)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.retryable).toBe(false);
  });
});
