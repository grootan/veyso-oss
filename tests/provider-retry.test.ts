import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "@veyso/core";
import { withRetry } from "../apps/worker/src/retry.js";

/**
 * Providers go briefly busy, and say so.
 *
 * Gemini answers a spike with 503 and the words "Spikes in demand are usually
 * temporary. Please try again later." That error is already flagged retryable
 * where it is raised — the flag was simply never acted on for the visual
 * analysis, so a temporary spike permanently cost a project its richest
 * context. Voice has retried through exactly this since before the step
 * history existed; this is that helper, shared.
 */

const transient = () => new ProviderError("busy", true);
const permanent = () => new ProviderError("that voice needs a paid plan", false);

// The waits are real time; collapse them so the suite stays fast.
const noWait = { attempts: 4, backoffMs: 0, label: "test" };

describe("withRetry", () => {
  it("returns the first success without waiting", async () => {
    const attempt = vi.fn().mockResolvedValue("done");
    expect(await withRetry(attempt, noWait)).toBe("done");
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("retries a transient fault and returns the eventual success", async () => {
    const attempt = vi.fn().mockRejectedValueOnce(transient()).mockResolvedValue("done");
    expect(await withRetry(attempt, noWait)).toBe("done");
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("does not retry a fault the provider called permanent", async () => {
    // Waiting cannot fix a rejected voice or an exhausted quota, and retrying
    // one turns an immediate, accurate error into a slow one.
    const attempt = vi.fn().mockRejectedValue(permanent());
    await expect(withRetry(attempt, noWait)).rejects.toThrow(/paid plan/);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("does not retry an error that is not a provider fault", async () => {
    const attempt = vi.fn().mockRejectedValue(new TypeError("bug in our own code"));
    await expect(withRetry(attempt, noWait)).rejects.toThrow(TypeError);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("gives up after the configured number of attempts", async () => {
    const attempt = vi.fn().mockRejectedValue(transient());
    await expect(withRetry(attempt, { ...noWait, attempts: 3 })).rejects.toThrow(/busy/);
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it("rethrows the provider's own error, not a summary of it", async () => {
    // The caller records this message in the step history, and "busy" is less
    // useful than what the provider actually said.
    const original = new ProviderError("Gemini request failed (503): high demand", true);
    const attempt = vi.fn().mockRejectedValue(original);
    await expect(withRetry(attempt, { ...noWait, attempts: 2 })).rejects.toBe(original);
  });

  it("backs off further on each attempt", async () => {
    const waits: number[] = [];
    const attempt = vi.fn().mockRejectedValue(transient());
    await expect(
      withRetry(attempt, { attempts: 4, backoffMs: 10, label: "test", sleep: async (ms) => void waits.push(ms) }),
    ).rejects.toThrow();
    // Linear, not constant: a provider under load needs longer each time, and
    // three immediate retries are three more requests into the same spike.
    expect(waits).toEqual([10, 20, 30]);
  });
});
