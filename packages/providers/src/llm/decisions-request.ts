import { ProviderError } from "@veyso/core";

/**
 * One request to OpenAI's Decisions API, retried the way a long pipeline needs.
 *
 * Shared by the frame judge and the transcript cut provider. The frame judge
 * had retries and a timeout and the cut provider had neither, so a single rate
 * limit on one stretch threw the whole model answer away and auto-cut quietly
 * fell back to the timings heuristic, which cuts every silent stretch.
 */

/** The only model the endpoint serves while it is in beta. */
export const DECISIONS_MODEL = "gpt-6-luna";

/** Read on every call, so a test or a proxy can point it elsewhere without a restart. */
export const decisionsEndpoint = () =>
  (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "") + "/decisions";

/** Per attempt. A stalled connection over hundreds of frames would otherwise block the entire pipeline. */
const REQUEST_TIMEOUT_MS = 30_000;

const DEFAULT_ATTEMPTS = 4;

export interface DecisionsRequestOptions {
  /** Attempts in all, the first included. */
  maxAttempts?: number;
  /** Injected so tests do not wait out the backoff. */
  sleep?: (ms: number) => Promise<void>;
  /** The caller's own cancellation. Never retried: somebody asked for this to stop. */
  signal?: AbortSignal;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** OpenAI's own explanation of a failure, short enough to log. */
async function reason(response: Response): Promise<string> {
  try {
    const failure = (await response.json()) as { error?: { message?: unknown } };
    const message = failure?.error?.message;
    return typeof message === "string" && message.trim() !== "" ? `: ${message.trim().slice(0, 300)}` : "";
  } catch {
    // The status is enough on its own.
    return "";
  }
}

/**
 * Posts `body` and returns the parsed answer.
 *
 * Network errors, rate limits, server faults and a 200 whose body is not JSON
 * are retried with backoff of 2, 4 and 8 seconds; any other 4xx is a request
 * that will fail the same way every time, and is not. The final failure is a
 * `ProviderError` that says which of the two it was.
 */
export async function postDecisions<T = unknown>(
  apiKey: string,
  body: unknown,
  options: DecisionsRequestOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_ATTEMPTS;
  const sleep = options.sleep ?? realSleep;
  const payload = JSON.stringify(body);

  for (let attempt = 1; ; attempt += 1) {
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const backoff = () => sleep(1000 * 2 ** attempt);

    let response: Response;
    try {
      response = await fetch(decisionsEndpoint(), {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: payload,
        signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw new ProviderError("OpenAI Decisions request was cancelled", false);
      if (attempt >= maxAttempts) {
        throw new ProviderError(`OpenAI Decisions request failed: ${(error as Error).message}`, true);
      }
      await backoff();
      continue;
    }

    if (response.ok) {
      try {
        return (await response.json()) as T;
      } catch {
        if (options.signal?.aborted) throw new ProviderError("OpenAI Decisions request was cancelled", false);
        if (attempt >= maxAttempts) {
          throw new ProviderError("OpenAI Decisions returned a response that is not JSON", true);
        }
        await backoff();
        continue;
      }
    }

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= maxAttempts) {
      throw new ProviderError(
        `OpenAI Decisions request failed (${response.status})${await reason(response)}`,
        retryable,
      );
    }
    await backoff();
  }
}
