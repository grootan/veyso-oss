import { afterEach, describe, expect, it, vi } from "vitest";
import { GeminiVideoAnalysisProvider } from "@veyso/providers";
import { estimateCostUsd, videoAnalysisSchema } from "@veyso/core";

/**
 * The visual analysis is the most expensive call in the pipeline and it was
 * recorded as costing nothing.
 *
 * Usage was reported as a count of frames, and frames are deliberately priced
 * at zero because the provider bills in tokens "it does not report back here".
 * It does report them — every `generateContent` response carries
 * `usageMetadata` — the parser simply threw them away with the rest of the
 * body.
 */

const RESPONSE = {
  candidates: [
    {
      content: {
        parts: [{ text: JSON.stringify({ duration: 12, scenes: [{ start: 0, end: 12, description: "a form" }] }) }],
      },
    },
  ],
  usageMetadata: { promptTokenCount: 18_432, candidatesTokenCount: 611, totalTokenCount: 19_043 },
};

const stubFetch = (body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body } as unknown as Response),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Gemini visual analysis usage", () => {
  it("reports the tokens the response says were spent", async () => {
    stubFetch(RESPONSE);
    const result = await new GeminiVideoAnalysisProvider("k").analyzeVisuals({
      durationSeconds: 12,
      keyframes: [{ timestamp: 0, imagePath: "/dev/null" }],
    });

    expect(result.usage).toEqual({ inputTokens: 18_432, outputTokens: 611 });
  });

  it("leaves usage absent when the provider does not report it", async () => {
    // Reporting zero would be a claim that the call was free, which is the
    // error being fixed. Absent means unknown.
    stubFetch({ ...RESPONSE, usageMetadata: undefined });
    const result = await new GeminiVideoAnalysisProvider("k").analyzeVisuals({
      durationSeconds: 12,
      keyframes: [{ timestamp: 0, imagePath: "/dev/null" }],
    });

    expect(result.usage).toBeUndefined();
  });
});

describe("videoAnalysisSchema", () => {
  it("still accepts an analysis stored before usage was recorded", () => {
    // Cached blobs are re-parsed on every cache hit; a required field here
    // would invalidate every analysis already on disk.
    expect(videoAnalysisSchema.safeParse({ duration: 5, scenes: [] }).success).toBe(true);
  });

  it("carries usage through a round trip", () => {
    const parsed = videoAnalysisSchema.parse({
      duration: 5,
      scenes: [],
      usage: { inputTokens: 10, outputTokens: 2 },
    });
    expect(parsed.usage?.inputTokens).toBe(10);
  });
});

describe("pricing a visual analysis", () => {
  it("costs Gemini tokens instead of returning zero", () => {
    const cost = estimateCostUsd({
      provider: "gemini",
      kind: "vision",
      operation: "video_analysis",
      quantity: 19_043,
      unit: "tokens",
      inputTokens: 18_432,
      outputTokens: 611,
    });
    expect(cost).toBeGreaterThan(0);
  });

  it("still refuses to invent a price for a frame count", () => {
    // The frames rule stays for anything that genuinely cannot report tokens.
    const cost = estimateCostUsd({
      provider: "gemini",
      kind: "vision",
      operation: "video_analysis",
      quantity: 40,
      unit: "frames",
    });
    expect(cost).toBe(0);
  });
});
