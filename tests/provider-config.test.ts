import { afterEach, describe, expect, it, vi } from "vitest";
import { createProviders, createScriptProvider } from "@veyso/providers";

/**
 * The factory reads from an explicit config now rather than reaching for
 * `process.env` itself, so that a key saved on the settings page and a model
 * chosen for one project both reach the providers. What must not regress is the
 * fallback: passing nothing has to behave exactly as it did before any of that
 * existed, because the CLI still does.
 */
afterEach(() => vi.unstubAllEnvs());

describe("createScriptProvider with an explicit model", () => {
  it("uses the given model", () => {
    const provider = createScriptProvider("sk-ant", "claude-opus-5") as unknown as { model: string };
    expect(provider.model).toBe("claude-opus-5");
  });

  it("has a default of its own when none is given", () => {
    const provider = createScriptProvider("sk-ant", undefined) as unknown as { model: string };
    expect(provider.model).toBeTruthy();
  });
});

describe("createProviders", () => {
  it("returns mocks under test regardless of what it is handed", () => {
    const bundle = createProviders({ openaiApiKey: "sk-real", elevenLabsApiKey: "sk-real" });
    expect(bundle.script.name).toBe("mock");
    expect(bundle.transcription.name).toBe("mock");
    expect(bundle.voice.name).toBe("mock");
  });

  it("prefers the config over the environment", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PROVIDERS", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-from-env");
    const bundle = createProviders({ anthropicApiKey: "sk-from-settings" });
    expect((bundle.script as unknown as { model: string }).model).toBeDefined();
    expect(bundle.script.name).toBe("anthropic");
  });

  it("still reads the environment when the config is empty", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PROVIDERS", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-from-env");
    expect(createProviders().script.name).toBe("anthropic");
  });

  it("does not let an OpenAI key write a script", () => {
    // OpenAI transcribes. It used to be able to do both, chosen by an
    // environment variable no part of the interface could set.
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PROVIDERS", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const bundle = createProviders({ openaiApiKey: "sk-openai" });
    expect(bundle.transcription.name).toBe("openai-whisper");
    expect(bundle.script.name).toBe("mock");
  });

  it("prefers a saved default narrator over the environment", () => {
    // The voice used to be read straight from process.env deep inside the
    // worker, which meant a voice chosen on the settings page was ignored.
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PROVIDERS", "");
    vi.stubEnv("ELEVENLABS_API_KEY", "sk-eleven");
    vi.stubEnv("ELEVENLABS_VOICE_ID", "voice-from-env");
    const bundle = createProviders({ elevenLabsVoiceId: "voice-from-settings" });
    expect((bundle.voice as unknown as { defaultVoiceId: string }).defaultVoiceId).toBe("voice-from-settings");
  });

  it("falls back to the environment voice when nothing is saved", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PROVIDERS", "");
    vi.stubEnv("ELEVENLABS_API_KEY", "sk-eleven");
    vi.stubEnv("ELEVENLABS_VOICE_ID", "voice-from-env");
    const bundle = createProviders();
    expect((bundle.voice as unknown as { defaultVoiceId: string }).defaultVoiceId).toBe("voice-from-env");
  });

  it("treats a blank config value as absent rather than as a key", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PROVIDERS", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(createProviders({ anthropicApiKey: "   " }).script.name).toBe("mock");
  });
});
