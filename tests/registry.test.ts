import { afterEach, describe, expect, it, vi } from "vitest";
import { videoAnalysisSchema } from "@veyso/core";
import { createRegistry } from "@veyso/providers";

/**
 * The registry is the only place that knows which vendor does what. If it can
 * be persuaded to hand back a mock, or the wrong provider for a mode, the
 * pipeline produces plausible output from the wrong account — which is the
 * kind of wrong nobody notices until the bill.
 */
afterEach(() => vi.unstubAllEnvs());

const live = (over: Record<string, string> = {}) => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PROVIDERS", "");
  vi.stubEnv("SCRIPT_PROVIDER", "");
  for (const key of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
    "ELEVENLABS_API_KEY",
    "ELEVENLABS_VOICE_ID",
  ]) {
    vi.stubEnv(key, "");
  }
  for (const [k, v] of Object.entries(over)) vi.stubEnv(k, v);
};

describe("provider registry — individual mode", () => {
  it("returns null rather than a stub when nothing is configured", () => {
    live();
    const registry = createRegistry({ providerMode: "individual" });
    expect(registry.getVideoAnalyzer()).toBeNull();
    expect(registry.getScriptProvider()).toBeNull();
    expect(registry.getTranscriptionProvider()).toBeNull();
    expect(registry.getVoiceProvider()).toBeNull();
  });

  it("uses Gemini for visual analysis when a key is present", () => {
    live();
    const registry = createRegistry({ providerMode: "individual", geminiApiKey: "AIza-test" });
    expect(registry.getVideoAnalyzer()?.name).toBe("gemini");
  });

  it("gives the script to Anthropic and never routes transcription elsewhere", () => {
    live();
    const registry = createRegistry({
      providerMode: "individual",
      openaiApiKey: "sk-openai",
      anthropicApiKey: "sk-ant",
    });
    expect(registry.getScriptProvider()?.name).toBe("anthropic");
    expect(registry.getTranscriptionProvider()?.name).toBe("openai-whisper");
  });

  it("offers no script provider on an OpenAI key alone", () => {
    // OpenAI transcribes. It used to write too, chosen by an environment
    // variable nothing in the interface could set.
    live();
    const registry = createRegistry({ providerMode: "individual", openaiApiKey: "sk-openai" });
    expect(registry.getScriptProvider()).toBeNull();
    expect(registry.getTranscriptionProvider()?.name).toBe("openai-whisper");
  });

  it("lets a project's own model outrank the account default", () => {
    // The editor writes `Project.scriptModel`; the settings page writes
    // `anthropicModel`. The project's choice is the more specific one.
    live();
    const registry = createRegistry({
      providerMode: "individual",
      anthropicApiKey: "sk-ant",
      anthropicModel: "claude-haiku-4-5",
      scriptModel: "claude-opus-5",
    });
    expect((registry.getScriptProvider() as unknown as { model: string }).model).toBe("claude-opus-5");
  });

  it("uses the account default when a project has not chosen", () => {
    live();
    const registry = createRegistry({
      providerMode: "individual",
      anthropicApiKey: "sk-ant",
      anthropicModel: "claude-haiku-4-5",
    });
    expect((registry.getScriptProvider() as unknown as { model: string }).model).toBe("claude-haiku-4-5");
  });

  it("needs both a voice key and a voice id before speaking", () => {
    live();
    expect(createRegistry({ elevenLabsApiKey: "sk-e" }).getVoiceProvider()).toBeNull();
    expect(createRegistry({ elevenLabsApiKey: "sk-e", elevenLabsVoiceId: "v1" }).getVoiceProvider()?.name).toBe(
      "elevenlabs",
    );
  });
});

describe("provider registry — openrouter mode", () => {
  it("routes the script through OpenRouter", () => {
    live();
    const registry = createRegistry({ providerMode: "openrouter", openrouterApiKey: "sk-or" });
    expect(registry.getScriptProvider()?.name).toBe("openrouter");
  });

  it("still uses OpenAI for transcription — it is not a chat completion", () => {
    live();
    const registry = createRegistry({
      providerMode: "openrouter",
      openrouterApiKey: "sk-or",
      openaiApiKey: "sk-openai",
    });
    expect(registry.getTranscriptionProvider()?.name).toBe("openai-whisper");
  });

  it("still uses ElevenLabs for voice", () => {
    live();
    const registry = createRegistry({
      providerMode: "openrouter",
      openrouterApiKey: "sk-or",
      elevenLabsApiKey: "sk-e",
      elevenLabsVoiceId: "v1",
    });
    expect(registry.getVoiceProvider()?.name).toBe("elevenlabs");
  });

  it("offers no visual analyser rather than guessing a model can see", () => {
    live();
    const registry = createRegistry({
      providerMode: "openrouter",
      openrouterApiKey: "sk-or",
      geminiApiKey: "AIza-test",
    });
    expect(registry.getVideoAnalyzer()).toBeNull();
  });
});

describe("normalized video analysis", () => {
  it("fills in the defaults a sparse provider response omits", () => {
    const result = videoAnalysisSchema.parse({
      duration: 60,
      scenes: [{ start: 0, end: 8 }],
    });
    expect(result.scenes[0]).toMatchObject({ description: "", actions: [], visualQuality: "good", relevance: 0.5 });
  });

  it("rejects a relevance outside 0..1", () => {
    const bad = { duration: 60, scenes: [{ start: 0, end: 8, relevance: 4 }] };
    expect(videoAnalysisSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an unknown quality rating", () => {
    const bad = { duration: 60, scenes: [{ start: 0, end: 8, visualQuality: "cinematic" }] };
    expect(videoAnalysisSchema.safeParse(bad).success).toBe(false);
  });
});

describe("capabilities are declared, not assumed", () => {
  it("the Gemini adapter says it takes images, not video", async () => {
    const { GeminiVideoAnalysisProvider } = await import("@veyso/providers");
    const provider = new GeminiVideoAnalysisProvider("AIza-test");
    // It sends frames. Claiming video would invite a caller to hand it a file.
    expect(provider.capabilities).toEqual({ text: true, image: true, video: false, audio: false });
  });
});

describe("keyframe selection", () => {
  /**
   * Which frames get sent decides what the analysis costs. These guard the two
   * ways that goes wrong: sending a dozen near-identical frames from one busy
   * second, or sending nothing at all because the picture never changed.
   */
  it("spreads frames out instead of clustering on one busy moment", async () => {
    const { pickKeyframeTimes } = await import("@veyso/media");
    // Ten scene changes inside two seconds, on a two-minute recording.
    const clustered = Array.from({ length: 10 }, (_, i) => 30 + i * 0.2);
    const picked = pickKeyframeTimes(120, clustered, 12);
    expect(picked.length).toBeLessThan(clustered.length);
    for (let i = 1; i < picked.length; i += 1) expect(picked[i] - picked[i - 1]).toBeGreaterThan(1.4);
  });

  it("samples evenly when nothing changes — a static recording still needs describing", async () => {
    const { pickKeyframeTimes } = await import("@veyso/media");
    const picked = pickKeyframeTimes(60, [], 12);
    expect(picked.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...picked)).toBeLessThan(60);
    expect(Math.min(...picked)).toBeGreaterThan(0);
  });

  it("never returns more than the cap", async () => {
    const { pickKeyframeTimes } = await import("@veyso/media");
    const many = Array.from({ length: 200 }, (_, i) => i * 3);
    expect(pickKeyframeTimes(600, many, 12).length).toBeLessThanOrEqual(12);
  });

  it("has nothing to sample from a zero-length recording", async () => {
    const { pickKeyframeTimes } = await import("@veyso/media");
    expect(pickKeyframeTimes(0, [1, 2], 12)).toEqual([]);
  });
});
