import Anthropic from "@anthropic-ai/sdk";
import { ProviderError } from "@veyso/core";

/**
 * The underlying failure is carried as `details`, not dropped.
 *
 * `ProviderError` has taken a details argument all along and the other mappers
 * do not use it, which is how "Anthropic request failed" ends up being the
 * only thing anybody knows about a broken call. This generation happens on a
 * background job during somebody's signup — there is no one watching a console
 * to reproduce it, so whatever the API said is the only evidence there will
 * ever be.
 */
export function toProviderError(error: unknown): ProviderError {
  const detail = error instanceof Error ? error.message : String(error);
  if (error instanceof Anthropic.RateLimitError) return new ProviderError("Anthropic rate limit reached", true, detail);
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError("Could not reach the Anthropic API", true, detail);
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 500;
    return new ProviderError(`Anthropic request failed (${status})`, status >= 500, detail);
  }
  return new ProviderError("Anthropic request failed", false, detail);
}
