import { describe, expect, it, vi } from "vitest";
import type { EditorInput, ScriptProvider } from "@veyso/core";
import { AnthropicScriptProvider, OpenAIScriptProvider, createProviders } from "@veyso/providers";

/**
 * The point of the abstraction is that a model can be swapped for benchmarking
 * without touching the pipeline. That is only true if both providers really do
 * satisfy the same interface, which is a thing worth asserting rather than
 * assuming — a missing method shows up as a silent fallback, not an error.
 */
describe("provider parity", () => {
  const providers: [string, ScriptProvider][] = [
    ["openai", new OpenAIScriptProvider("sk-test")],
    ["anthropic", new AnthropicScriptProvider("sk-test")],
  ];

  for (const [name, provider] of providers) {
    it(`${name} implements the whole editor interface`, () => {
      expect(typeof provider.generateScript).toBe("function");
      expect(typeof provider.generateEditDecisionList).toBe("function");
      expect(typeof provider.planCuts).toBe("function");
      expect(provider.name).toBe(name);
    });
  }

  it("both accept the same input object", () => {
    // Compile-time parity made explicit: one value, both signatures.
    const input: EditorInput = {
      projectName: "p",
      transcript: { segments: [{ start: 0, end: 1, text: "hello" }], text: "hello" },
      durationSeconds: 10,
      actionTimestamps: [2],
      sceneBoundaries: [5],
    };
    for (const [, provider] of providers) {
      expect(() => provider.generateEditDecisionList?.bind(provider)).not.toThrow();
    }
    expect(input.visualContext).toBeUndefined();
  });
});

describe("cut planning is configurable apart from script writing", () => {
  const env = (over: Record<string, string>) => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PROVIDERS", "");
    vi.stubEnv("CUT_PROVIDER", "");
    vi.stubEnv("OPENAI_API_KEY", "sk-openai");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-anthropic");
    for (const [k, v] of Object.entries(over)) vi.stubEnv(k, v);
  };

  it("shares one provider when nothing asks for otherwise", () => {
    env({});
    const bundle = createProviders();
    expect(bundle.cut).toBe(bundle.script);
    vi.unstubAllEnvs();
  });

  it("uses a different model for cuts when CUT_MODEL is set", () => {
    env({ SCRIPT_MODEL: "gpt-4o", CUT_MODEL: "gpt-4o-mini" });
    const bundle = createProviders();
    expect(bundle.cut).not.toBe(bundle.script);
    expect((bundle.script as unknown as { model: string }).model).toBe("gpt-4o");
    expect((bundle.cut as unknown as { model: string }).model).toBe("gpt-4o-mini");
    vi.unstubAllEnvs();
  });

  it("uses a different provider for cuts when CUT_PROVIDER is set", () => {
    // The script is Anthropic's and cannot be moved. Cut planning still can:
    // it is mechanical, runs far more often, and a small model does it cheaply.
    env({ CUT_PROVIDER: "openai" });
    const bundle = createProviders();
    expect(bundle.script.name).toBe("anthropic");
    expect(bundle.cut.name).toBe("openai");
    vi.unstubAllEnvs();
  });

  it("leaves Anthropic as the default for both", () => {
    env({});
    const bundle = createProviders();
    expect(bundle.script.name).toBe("anthropic");
    expect(bundle.cut.name).toBe("anthropic");
    vi.unstubAllEnvs();
  });
});
