import { describe, expect, it } from "vitest";
import { defaultRates, estimateCostUsd, formatUsd, ratesFromEnv } from "@veyso/core";

/**
 * These numbers end up in front of someone deciding whether to press a button
 * again, so the failure that matters is a plausible-looking wrong total.
 */
describe("estimateCostUsd", () => {
  it("charges transcription by the minute", () => {
    expect(estimateCostUsd({ provider: "openai", kind: "transcription", quantity: 10, unit: "minutes" })).toBeCloseTo(
      0.06,
      5,
    );
  });

  it("charges speech by the thousand characters", () => {
    expect(estimateCostUsd({ provider: "elevenlabs", kind: "voice", quantity: 2000, unit: "characters" })).toBeCloseTo(
      0.6,
      5,
    );
  });

  it("charges input and output tokens at their own rates", () => {
    const cost = estimateCostUsd({
      provider: "openai",
      kind: "script",
      quantity: 3000,
      unit: "tokens",
      inputTokens: 2000,
      outputTokens: 1000,
    });
    // 2000 in at $0.15/M plus 1000 out at $0.60/M.
    expect(cost).toBeCloseTo(0.0003 + 0.0006, 6);
  });

  it("uses the cheaper rate when only a total is known", () => {
    // Guessing the split would let an estimate overstate a bill nobody can see.
    const cost = estimateCostUsd({ provider: "openai", kind: "script", quantity: 1_000_000, unit: "tokens" });
    expect(cost).toBeCloseTo(defaultRates.openaiInputPer1mTokens, 5);
  });

  it("bills anthropic at anthropic's rates, not openai's", () => {
    const usage = { kind: "script", quantity: 1_000_000, unit: "tokens", inputTokens: 1_000_000 } as const;
    expect(estimateCostUsd({ ...usage, provider: "anthropic" })).toBeGreaterThan(
      estimateCostUsd({ ...usage, provider: "openai" }),
    );
  });

  it("takes rates from the environment, because plans differ", () => {
    const free = ratesFromEnv({ RATE_ELEVENLABS_PER_1K_CHARS: "0" });
    expect(estimateCostUsd({ provider: "elevenlabs", kind: "voice", quantity: 9999, unit: "characters" }, free)).toBe(
      0,
    );
  });

  it("ignores a nonsense rate rather than costing everything at zero", () => {
    expect(ratesFromEnv({ RATE_WHISPER_PER_MINUTE: "not-a-number" }).whisperPerMinute).toBe(
      defaultRates.whisperPerMinute,
    );
  });
});

describe("formatUsd", () => {
  it("does not round a real cost down to nothing", () => {
    // "$0.00" would say the pipeline was free, which is the opposite of the point.
    expect(formatUsd(0.004)).toBe("<$0.01");
    expect(formatUsd(0)).toBe("$0.00");
  });

  it("keeps precision below a dollar and drops it above", () => {
    expect(formatUsd(0.123)).toBe("$0.12");
    expect(formatUsd(4.567)).toBe("$4.57");
    // Two decimals everywhere above a cent, including the float noise a summed
    // cost arrives with: 0.2778700000000001 is a real value from the API.
    expect(formatUsd(0.2778700000000001)).toBe("$0.28");
    expect(formatUsd(0.01)).toBe("$0.01");
    // The floor still reports itself rather than rounding to nothing.
    expect(formatUsd(0.009)).toBe("<$0.01");
  });
});
