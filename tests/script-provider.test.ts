import { afterEach, describe, expect, it, vi } from "vitest";
import { createCutProvider, createScriptProvider, parseScript } from "@veyso/providers";

/**
 * Which model rewrites the transcript decides most of what a project costs.
 * The choice used to be made by whichever key happened to be in the
 * environment, then by a `SCRIPT_PROVIDER` variable no part of the interface
 * could set. Now there is no choice to get wrong: Anthropic writes, OpenAI
 * transcribes, and cut planning is its own decision.
 */
afterEach(() => vi.unstubAllEnvs());

const KEYS = { openai: "sk-openai", anthropic: "sk-anthropic" };

describe("createScriptProvider", () => {
  it("uses Anthropic when a key is present", () => {
    expect(createScriptProvider(KEYS.anthropic).name).toBe("anthropic");
  });

  it("falls back to the mock when no key is available", () => {
    expect(createScriptProvider(undefined).name).toBe("mock");
  });

  it("can be pinned to the mock even with a key present", () => {
    vi.stubEnv("SCRIPT_PROVIDER", "mock");
    expect(createScriptProvider(KEYS.anthropic).name).toBe("mock");
  });
});

describe("createCutProvider", () => {
  /**
   * Cut planning keeps the choice the script gave up. It is a mechanical
   * judgement over a transcript, made far more often than a script is written,
   * so a small OpenAI model is a legitimate thing to want here.
   */
  it("follows the script provider when nothing asks otherwise", () => {
    vi.stubEnv("CUT_PROVIDER", "");
    expect(createCutProvider(KEYS.openai, KEYS.anthropic).name).toBe("anthropic");
  });

  it("honours CUT_PROVIDER=openai", () => {
    vi.stubEnv("CUT_PROVIDER", "openai");
    expect(createCutProvider(KEYS.openai, KEYS.anthropic).name).toBe("openai");
  });

  it("ignores case and surrounding space in the request", () => {
    vi.stubEnv("CUT_PROVIDER", "  OpenAI  ");
    expect(createCutProvider(KEYS.openai, KEYS.anthropic).name).toBe("openai");
  });

  // The three below are the reason this is a throw and not a fallback. Quietly
  // using the other provider bills the wrong account; quietly using the mock
  // ships a placeholder cut plan that looks like a real one.
  it("refuses to substitute Anthropic when OpenAI was asked for and has no key", () => {
    vi.stubEnv("CUT_PROVIDER", "openai");
    expect(() => createCutProvider(undefined, KEYS.anthropic)).toThrow(/no OpenAI key is configured/);
  });

  it("refuses to substitute OpenAI when Anthropic was asked for and has no key", () => {
    vi.stubEnv("CUT_PROVIDER", "anthropic");
    expect(() => createCutProvider(KEYS.openai, undefined)).toThrow(/ANTHROPIC_API_KEY/);
  });

  it("rejects a misspelled provider rather than guessing", () => {
    vi.stubEnv("CUT_PROVIDER", "opanai");
    expect(() => createCutProvider(KEYS.openai, KEYS.anthropic)).toThrow(/openai, decisions, anthropic or mock/);
  });
});

describe("parseScript", () => {
  it("reports a silent recording as such, not as a broken model", () => {
    // Models that behave well return no scenes when there is nothing to say.
    // Reporting that as a validation failure blames the model for the truth.
    expect(() => parseScript('{"scenes":[]}')).toThrow(/no speech in this recording/i);
  });

  it("still rejects genuinely malformed output", () => {
    expect(() => parseScript('{"scenes":[{"id":"a"}]}')).toThrow(/failed validation/i);
  });

  it("accepts a well-formed script", () => {
    const raw = '{"scenes":[{"id":"scene-1","script":"Hello.","sourceStart":0,"sourceEnd":2}]}';
    expect(parseScript(raw).scenes).toHaveLength(1);
  });
});
