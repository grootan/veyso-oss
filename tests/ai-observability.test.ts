import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AiObservability from "../packages/providers/src/ai-observability.js";

/**
 * What leaves the worker when an AI call finishes.
 *
 * Almost all of this is about what does *not* leave. For most products the
 * prompt is a reasonable thing to put in analytics; for this one the prompt is
 * the customer's recording — their transcript, the descriptions Gemini wrote
 * from their screen, the script it produced — and veyso.io/privacy tells
 * customers that PostHog records "product usage, not to identify individuals to
 * third parties", listing separately every provider that does see their
 * content.
 *
 * So the default has to hold without anybody remembering it, which is what
 * these pin. The generated integration sent prompts and completions verbatim.
 */
interface Sent {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
}

// vi.hoisted, because a vi.mock factory is lifted above every const in the
// file — a plain array declared here is still in its temporal dead zone when
// the factory closes over it, and the mock silently records into nothing.
const { captured } = vi.hoisted(() => ({ captured: [] as Sent[] }));

vi.mock("posthog-node", () => ({
  PostHog: class {
    capture(payload: Sent) {
      captured.push(payload);
    }
    async shutdown() {}
  },
}));

const TRANSCRIPT = "So the first thing you do is open the invoice for Northwind Trading and hit approve.";

const generation = {
  provider: "anthropic",
  model: "claude-opus-5",
  input: [
    { role: "system", content: "You write product demo scripts." },
    { role: "user", content: TRANSCRIPT },
  ],
  output: [{ role: "assistant", content: "Open the invoice and approve it." }],
  inputTokens: 1200,
  outputTokens: 240,
  latencySeconds: 3.1,
};

// Imported inside beforeEach, so each case gets the module with its own
// environment rather than one client cached from whichever ran first.
let mod: typeof AiObservability;

beforeEach(async () => {
  captured.length = 0;
  vi.stubEnv("VEYSO_POSTHOG_KEY", "phc_test");
  vi.stubEnv("VEYSO_POSTHOG_HOST", "https://us.i.posthog.com");
  vi.stubEnv("POSTHOG_AI_CAPTURE_CONTENT", "");
  mod = await import("../packages/providers/src/ai-observability.js");
  mod.resetAiObservability();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const run = (extra: Record<string, unknown> = {}) =>
  mod.withAiObservabilityContext({ sessionId: "project-abc", traceId: "job-1", ...extra }, () =>
    mod.captureAiGeneration(generation),
  );

describe("what is sent about an AI call", () => {
  it("sends the measurements, which is what the observability is for", () => {
    run();

    expect(captured).toHaveLength(1);
    expect(captured[0].event).toBe("$ai_generation");
    expect(captured[0].properties).toMatchObject({
      $ai_model: "claude-opus-5",
      $ai_provider: "anthropic",
      $ai_input_tokens: 1200,
      $ai_output_tokens: 240,
      $ai_latency: 3.1,
      $ai_trace_id: "job-1",
      $ai_session_id: "project-abc",
    });
  });

  it("does not send a word of the recording", () => {
    run();

    // The whole point. Asserted against the serialised event rather than
    // against one field, because the text must not appear anywhere in it.
    const wire = JSON.stringify(captured[0]);
    expect(wire).not.toContain("Northwind");
    expect(wire).not.toContain(TRANSCRIPT);
    expect(wire).not.toContain("Open the invoice and approve it.");
  });

  it("keeps the shape, so a generation is still readable in the UI", () => {
    run();

    const input = captured[0].properties.$ai_input as Array<{ role: string; content: string }>;
    expect(input).toHaveLength(2);
    expect(input[0].role).toBe("system");
    // The length is a fact about the request, not about the recording, and it
    // is what makes "the prompt got huge" visible without reading it.
    expect(input[1].content).toBe(`[${TRANSCRIPT.length} characters, not captured]`);
  });

  it("says which of the two it is doing", () => {
    run();
    // Otherwise "we are not capturing this" and "the model said nothing" look
    // identical on a chart.
    expect(captured[0].properties.$ai_content_captured).toBe(false);
  });

  it("sends the content only when a deployment has deliberately said so", () => {
    vi.stubEnv("POSTHOG_AI_CAPTURE_CONTENT", "true");
    run();

    expect(JSON.stringify(captured[0])).toContain("Northwind");
    expect(captured[0].properties.$ai_content_captured).toBe(true);
  });

  it("treats anything other than a plain yes as no", () => {
    for (const value of ["", "0", "false", "no", "maybe", "TRUE-ish"]) {
      captured.length = 0;
      vi.stubEnv("POSTHOG_AI_CAPTURE_CONTENT", value);
      run();
      expect(JSON.stringify(captured[0]), `"${value}" was read as yes`).not.toContain("Northwind");
    }
  });
});

describe("who the event is attributed to", () => {
  it("does not mint a person for every project", () => {
    run();

    // Without a signed-in user the distinct id falls back to the project, so
    // every project PostHog had never seen became a new person — thousands of
    // profiles that are not people.
    expect(captured[0].properties.$process_person_profile).toBe(false);
  });

  it("uses the real person when there is one", () => {
    run({ distinctId: "user_123" });

    expect(captured[0].distinctId).toBe("user_123");
    expect(captured[0].properties.$process_person_profile).toBeUndefined();
  });
});

describe("when nothing is configured", () => {
  it("sends nothing rather than failing", async () => {
    vi.stubEnv("VEYSO_POSTHOG_KEY", "");
    vi.stubEnv("POSTHOG_API_KEY", "");
    mod.resetAiObservability();

    // `docker compose up` with no keys is a supported way to run this, and the
    // generated version threw in development — which would have stopped the
    // worker dead on a laptop that has never had a PostHog project.
    expect(() => run()).not.toThrow();
    expect(captured).toHaveLength(0);
  });

  it("ignores a call made outside a job", () => {
    // Nothing to attribute it to, and an ungrouped generation is noise in a
    // view built entirely around traces.
    expect(() => mod.captureAiGeneration(generation)).not.toThrow();
    expect(captured).toHaveLength(0);
  });
});
