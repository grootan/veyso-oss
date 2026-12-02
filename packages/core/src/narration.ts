/**
 * How many words fit in a stretch of recording.
 *
 * Narration has to fit the recording, because the recording is the thing that
 * cannot be made longer: it is somebody's screen, already captured. When the
 * words run past it the builder has to cut the tail, and a line that stops
 * mid-sentence is a bad video however politely it was warned about.
 *
 * So the writing is given the number. "Keep each scene to one or two sentences
 * a narrator can read in the time available" was the whole of the guidance
 * before this, and a model handed no figure writes to the sense of the sentence
 * rather than to the clock.
 */

/**
 * Words per second a synthesised narrator gets through.
 *
 * Measured against the voices this product actually uses, at their default
 * rate. It sits here rather than in the worker because two places need to
 * agree on it — the prompt that writes to a budget and the check that decides
 * whether what came back fits — and they used to be the same number written
 * twice.
 */
export const SPEAKING_WORDS_PER_SECOND = 2.5;

/**
 * The words that fit in a number of seconds, with a margin.
 *
 * Deliberately under the arithmetic. Synthesis is not metronomic — a long
 * sentence with commas in it takes longer than its word count suggests, and
 * voices differ — so a budget computed exactly produces narration that fits on
 * average and overruns about half the time. The margin buys the difference
 * between "usually fits" and "fits".
 */
export function narrationWordBudget(seconds: number, margin = 0.85): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.max(1, Math.floor(seconds * SPEAKING_WORDS_PER_SECOND * margin));
}

/**
 * How long a line is expected to take before anything has been spoken.
 *
 * The estimate the cut is planned from. Once a scene has been voiced its
 * measured duration is read instead — this is a first pass, not a standing
 * assumption.
 */
export function estimatedNarrationSeconds(words: number): number {
  return Math.max(0, words) / SPEAKING_WORDS_PER_SECOND;
}
