import { afterEach, describe, expect, it } from "vitest";
import { ProviderNotConfiguredError } from "@veyso/core";
import { createProviders, providerGapMessage, unconfiguredProviders, type ProviderConfig } from "@veyso/providers";

/**
 * A missing key does not fail — it silently substitutes a mock, and the mock
 * produces plausible output. A user who uploads a recording without a
 * transcription key gets six canned sentences about Veyso's own dashboard and
 * no indication that their video was never listened to.
 *
 * These tests pin the check that turns that silence into a refusal.
 */

// The factory reads process.env as a fallback for every key, so a stray value
// in the ambient environment would make these pass for the wrong reason.
const CLEARED = [
  "PROVIDERS",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_VOICE_ID",
  "SCRIPT_PROVIDER",
  "CUT_PROVIDER",
] as const;

const saved = new Map<string, string | undefined>();
for (const name of CLEARED) saved.set(name, process.env[name]);

const withEnv = (values: Record<string, string | undefined>, run: () => void) => {
  for (const name of CLEARED) delete process.env[name];
  // NODE_ENV is "test" under vitest, which forces mock mode; these cases are
  // about what a running server would do, so they need it out of the way.
  const priorNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    run();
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

// The config is passed twice on purpose: the bundle answers "is this a mock",
// and the config answers "is a narrator chosen", which a real-but-mute voice
// client cannot tell you.
const gaps = (config: ProviderConfig = {}) => unconfiguredProviders(createProviders(config), config);

describe("unconfiguredProviders", () => {
  it("names every content provider when nothing is configured", () => {
    withEnv({}, () => {
      expect(gaps()).toEqual(["transcription", "script", "voice"]);
    });
  });

  it("reports nothing when the content providers are all real", () => {
    withEnv({}, () => {
      // Both keys: OpenAI hears the recording, Anthropic writes from it.
      expect(
        gaps({
          openaiApiKey: "sk-test",
          anthropicApiKey: "sk-ant",
          elevenLabsApiKey: "sk_test",
          elevenLabsVoiceId: "abc123",
        }),
      ).toEqual([]);
    });
  });

  it("reports voice alone when a key is saved but no narrator is chosen", () => {
    // The exact shape of a real report: the key is present, so telling the user
    // to add one would send them looking for something they already have.
    withEnv({}, () => {
      expect(gaps({ openaiApiKey: "sk-test", anthropicApiKey: "sk-ant", elevenLabsApiKey: "sk_test" })).toEqual([
        "voice",
      ]);
    });
  });

  it("reports the script when only OpenAI is configured", () => {
    // OpenAI transcribes and no longer writes. Before, an OpenAI key alone
    // reported no gaps and the pipeline ran end to end on it.
    withEnv({}, () => {
      const found = gaps({ openaiApiKey: "sk-test", elevenLabsApiKey: "sk_test", elevenLabsVoiceId: "abc" });
      expect(found).toContain("script");
      expect(found).not.toContain("transcription");
    });
  });

  it("reports transcription even when the script provider is satisfied elsewhere", () => {
    // Anthropic can write the script without OpenAI, but nothing else can hear
    // the recording — a real script rewritten from a fake transcript is still
    // fiction, so the gap must not be masked.
    withEnv({}, () => {
      const found = gaps({ anthropicApiKey: "sk-ant", elevenLabsApiKey: "sk_test", elevenLabsVoiceId: "abc" });
      expect(found).toContain("transcription");
      expect(found).not.toContain("script");
    });
  });

  it("reports nothing in deliberate mock mode", () => {
    // PROVIDERS=mock is someone asking for mocks on purpose, so that they can
    // exercise the pipeline offline. Blocking it would break the thing the
    // mocks exist for.
    withEnv({ PROVIDERS: "mock" }, () => {
      expect(gaps()).toEqual([]);
    });
  });

  it("does not report vision, which falls back to a real implementation", () => {
    // The heuristic vision provider is simpler, not fake — it looks at the
    // actual recording. Blocking on it would refuse work that would succeed.
    withEnv({}, () => {
      expect(gaps()).not.toContain("vision");
    });
  });

  it("does not report cut, which shares the script provider", () => {
    withEnv({}, () => {
      expect(gaps()).not.toContain("cut");
    });
  });
});

describe("providerGapMessage", () => {
  it("names the missing key for transcription", () => {
    const message = providerGapMessage(["transcription"], {});
    expect(message).toContain("OpenAI");
    // Names the variable, not the settings page: keys are read from the
    // environment now, and sending somebody to a form that no longer has the
    // field is worse than saying nothing.
    expect(message).toContain("OPENAI_API_KEY");
  });

  it("tells someone with a voice key to pick a narrator, not to add a key", () => {
    // The failure that prompted this: a saved ElevenLabs key with no voice id
    // still yields the mock. Telling that user to "add a key" sends them
    // looking for something they already have.
    const message = providerGapMessage(["voice"], { elevenLabsApiKey: "sk_test" });
    expect(message).toMatch(/narrator/i);
    expect(message).not.toMatch(/add an ElevenLabs key/i);
  });

  it("tells someone with no voice key to add one", () => {
    const message = providerGapMessage(["voice"], {});
    expect(message).toMatch(/ElevenLabs/i);
    expect(message).not.toMatch(/no narrator is chosen/i);
  });

  it("lists every gap when several are missing at once", () => {
    const message = providerGapMessage(["transcription", "script", "voice"], {});
    expect(message).toMatch(/OpenAI/);
    expect(message).toMatch(/ElevenLabs/i);
  });

  it("says the output would be placeholder rather than the user's recording", () => {
    // The whole point of the message: name the consequence, not just the gap.
    expect(providerGapMessage(["transcription"], {}).toLowerCase()).toContain("placeholder");
  });
});

describe("ProviderNotConfiguredError", () => {
  it("is a 409 with its own code, so a client can tell it from bad input", () => {
    // The client opens Settings for this one and corrects the request for a
    // validation error; collapsing them into one 400 would make that
    // undecidable.
    const error = new ProviderNotConfiguredError("nope", ["voice"]);
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("provider_not_configured");
  });

  it("names the providers in details so the client can link to the right setting", () => {
    const error = new ProviderNotConfiguredError("nope", ["transcription", "voice"]);
    expect(error.details).toEqual({ providers: ["transcription", "voice"] });
  });
});
