import { afterEach, describe, expect, it, vi } from "vitest";
import { GeminiVideoAnalysisProvider, VISION_MODEL_CHAIN } from "@veyso/providers";

/**
 * No single Gemini model has been reliable today.
 *
 * `gemini-flash-latest` answered 503, `gemini-pro-latest` answered 200 and then
 * 503 twice more. A 503 says this model is busy — which is a reason to ask a
 * different one, not to wait on this one. Waiting is right for a rate limit,
 * where the request is the problem; it is wrong for a spike, where the model is.
 */

const analysis = JSON.stringify({ duration: 12, scenes: [{ start: 0, end: 12, description: "a form" }] });

const ok = () => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ content: { parts: [{ text: analysis }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 },
  }),
});

const fail = (status: number, message = "nope") => ({
  ok: false,
  status,
  json: async () => ({ error: { message } }),
});

/** Records which model each call went to, so the order can be asserted. */
const spyFetch = (responses: Record<string, unknown>) => {
  const seen: string[] = [];
  const fetcher = vi.fn(async (url: string) => {
    const model = url.split("/models/")[1]?.split(":")[0] ?? "";
    seen.push(model);
    const response = responses[model];
    if (!response) throw new Error(`unexpected model ${model}`);
    return response as Response;
  });
  vi.stubGlobal("fetch", fetcher);
  return seen;
};

const analyse = (provider: GeminiVideoAnalysisProvider) =>
  provider.analyzeVisuals({ durationSeconds: 12, keyframes: [{ timestamp: 0, imagePath: "/dev/null" }] });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the visual analysis model chain", () => {
  it("tries the cheapest model first", async () => {
    const seen = spyFetch({ [VISION_MODEL_CHAIN[0]]: ok() });
    await analyse(new GeminiVideoAnalysisProvider("k"));
    expect(seen).toEqual([VISION_MODEL_CHAIN[0]]);
  });

  it("moves to the next model when one is busy, without waiting on it", async () => {
    const seen = spyFetch({
      [VISION_MODEL_CHAIN[0]]: fail(503, "high demand"),
      [VISION_MODEL_CHAIN[1]]: ok(),
    });
    const result = await analyse(new GeminiVideoAnalysisProvider("k"));
    expect(seen).toEqual([VISION_MODEL_CHAIN[0], VISION_MODEL_CHAIN[1]]);
    expect(result.model).toBe(VISION_MODEL_CHAIN[1]);
  });

  it("reports the model that answered, not the one it started with", async () => {
    // The ledger and the step summary both read this. Reporting the first
    // model would attribute the spend to something that never ran.
    spyFetch({
      [VISION_MODEL_CHAIN[0]]: fail(503),
      [VISION_MODEL_CHAIN[1]]: fail(503),
      [VISION_MODEL_CHAIN[2]]: ok(),
    });
    expect((await analyse(new GeminiVideoAnalysisProvider("k"))).model).toBe(VISION_MODEL_CHAIN[2]);
  });

  it("gives up once every model is busy, saying so", async () => {
    const seen = spyFetch(Object.fromEntries(VISION_MODEL_CHAIN.map((m) => [m, fail(503, "high demand")])));
    await expect(analyse(new GeminiVideoAnalysisProvider("k"))).rejects.toThrow(/high demand/);
    expect(seen).toEqual([...VISION_MODEL_CHAIN]);
  });

  it("stops at a rejected key instead of walking the whole chain", async () => {
    // A bad key fails identically on every model. Trying all three turns one
    // clear error into three confusing ones and wastes two round trips.
    const seen = spyFetch({ [VISION_MODEL_CHAIN[0]]: fail(403, "permission denied") });
    await expect(analyse(new GeminiVideoAnalysisProvider("k"))).rejects.toThrow();
    expect(seen).toEqual([VISION_MODEL_CHAIN[0]]);
  });

  it("stops at a retired model rather than silently using a different one", async () => {
    const seen = spyFetch({ [VISION_MODEL_CHAIN[0]]: fail(404, "no longer available to new users") });
    await expect(analyse(new GeminiVideoAnalysisProvider("k"))).rejects.toThrow(/no longer available/);
    expect(seen).toEqual([VISION_MODEL_CHAIN[0]]);
  });

  it("uses only the model that was explicitly configured", async () => {
    // An explicit choice is a choice. Falling past it would bill someone for a
    // model they did not pick.
    const seen = spyFetch({ "gemini-3.5-flash": fail(503) });
    await expect(analyse(new GeminiVideoAnalysisProvider("k", "gemini-3.5-flash"))).rejects.toThrow();
    expect(seen).toEqual(["gemini-3.5-flash"]);
  });
});
