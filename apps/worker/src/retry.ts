import { ProviderError } from "@veyso/core";

export interface RetryOptions {
  /** Total attempts, including the first. */
  attempts: number;
  /** Multiplied by the attempt number, so each wait is longer than the last. */
  backoffMs: number;
  /** Prefixes the log line, so a retry says which step is struggling. */
  label: string;
  /** Injectable so tests do not spend the backoff in real time. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Retries through a transient provider fault.
 *
 * Providers rate-limit and go briefly busy, and they say so: Gemini answers a
 * spike with 503 and "Spikes in demand are usually temporary. Please try again
 * later." Without this, one such blip costs whatever was being attempted — for
 * voice, a clip two thirds of the way through a run; for the visual analysis, a
 * project's richest context, permanently, after sixteen seconds of frame
 * extraction had already been paid for.
 *
 * Only faults the provider itself marked transient are retried. A rejected
 * voice, an exhausted quota or a bug in our own code fails immediately, because
 * waiting cannot fix any of them and retrying turns an accurate error into a
 * slow one.
 *
 * The original error is rethrown, never a summary: callers record it in the
 * step history, and "busy" is worth less than what the provider said.
 */
export async function withRetry<T>(attempt: () => Promise<T>, options: RetryOptions): Promise<T> {
  const wait = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      const transient = error instanceof ProviderError && error.retryable;
      if (!transient || tries >= options.attempts) throw error;
      console.warn(`[${options.label}] ${(error as Error).message} — retry ${tries}/${options.attempts - 1}`);
      await wait(options.backoffMs * tries);
    }
  }
}
