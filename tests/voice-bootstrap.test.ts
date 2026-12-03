import { afterEach, describe, expect, it } from "vitest";
import { ElevenLabsVoiceProvider, createProviders, unconfiguredProviders } from "@veyso/providers";

/**
 * The deadlock these tests exist to prevent.
 *
 * `createProviders` used to build the real ElevenLabs provider only when a key
 * AND a default voice id were both present, because the constructor threw
 * without a voice id. But the only way to discover a voice id is to list the
 * voices, and listing requires the real provider — so a freshly saved key could
 * never escape the mock, the settings page showed "No voices loaded yet", and
 * nothing the user could do from the interface would change it.
 *
 * A voice id is an argument to synthesis, not a precondition for having a
 * client.
 */

const CLEARED = ["PROVIDERS", "ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID", "OPENAI_API_KEY"] as const;
const saved = new Map<string, string | undefined>();
for (const name of CLEARED) saved.set(name, process.env[name]);

const live = <T>(run: () => T): T => {
  for (const name of CLEARED) delete process.env[name];
  const priorNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    return run();
  } finally {
    process.env.NODE_ENV = priorNodeEnv;
  }
};

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("ElevenLabsVoiceProvider without a narrator", () => {
  it("can be constructed from a key alone", () => {
    // This is the whole fix: a client with no voice chosen is still a client,
    // and it is the only thing that can tell you which voices exist.
    expect(() => new ElevenLabsVoiceProvider("sk_test")).not.toThrow();
  });

  it("still refuses a missing key", () => {
    expect(() => new ElevenLabsVoiceProvider("")).toThrow(/not configured/i);
  });

  it("exposes listVoices, which needs no voice id", () => {
    expect(typeof new ElevenLabsVoiceProvider("sk_test").listVoices).toBe("function");
  });

  it("refuses to synthesise when no narrator was chosen and none was passed", async () => {
    // Loudly, and naming the remedy. The pipeline used to substitute the string
    // "default", which is not a real ElevenLabs voice id and 404s partway
    // through a render — a confusing failure a long way from its cause.
    await expect(new ElevenLabsVoiceProvider("sk_test").generateSpeech({ text: "hello" })).rejects.toThrow(/narrator/i);
  });
});

describe("createProviders with a key but no narrator", () => {
  it("builds the real voice provider, so the settings page can list voices", () => {
    live(() => {
      expect(createProviders({ elevenLabsApiKey: "sk_test" }).voice.name).toBe("elevenlabs");
    });
  });

  it("still mocks when there is no key at all", () => {
    live(() => {
      expect(createProviders({}).voice.name).toBe("mock");
    });
  });
});

describe("unconfiguredProviders with a key but no narrator", () => {
  it("still reports voice as unconfigured", () => {
    // The provider is real, but it cannot speak. Reporting it as configured
    // would let an upload through that fails at narration instead.
    live(() => {
      const config = { elevenLabsApiKey: "sk_test" };
      expect(unconfiguredProviders(createProviders(config), config)).toContain("voice");
    });
  });

  it("reports voice as configured once a narrator is chosen", () => {
    live(() => {
      const config = {
        elevenLabsApiKey: "sk_test",
        elevenLabsVoiceId: "abc123",
        openaiApiKey: "sk-test",
        anthropicApiKey: "sk-ant",
      };
      expect(unconfiguredProviders(createProviders(config), config)).toEqual([]);
    });
  });
});
