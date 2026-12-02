import { ProviderError, edlSchema, type Edl } from "@veyso/core";
import { extractJsonObject } from "./prompt.js";

/**
 * Turning a model response into something the pipeline may act on.
 *
 * The contract is deliberately unforgiving: either a document that satisfies
 * the schema comes out, or the job fails with a message that says what was
 * wrong. There is no middle path where a half-parsed response becomes a
 * half-built timeline, because that failure is invisible — the render succeeds
 * and the video is quietly missing a step.
 *
 * One retry, and only one. Structured output makes malformed responses rare
 * enough that a second attempt usually succeeds; a third is a provider having a
 * bad day, and spending more of the user's money to discover that is not a
 * kindness.
 */
export async function parseWithRetry<T>(
  label: string,
  attempt: (retrying: boolean) => Promise<string>,
  parse: (raw: string) => T,
): Promise<T> {
  let firstFailure: string;
  try {
    return parse(await attempt(false));
  } catch (error) {
    firstFailure = (error as Error).message;
  }

  console.warn(`[ai] ${label} was unusable (${firstFailure}); retrying once`);

  try {
    return parse(await attempt(true));
  } catch (error) {
    throw new ProviderError(
      `The model returned an ${label} that could not be used, twice. First: ${firstFailure}. Then: ${(error as Error).message}`,
    );
  }
}

/**
 * Reads an EDL out of a model response.
 *
 * Structural problems are the schema's business. What is checked here is the
 * one thing the schema cannot know: whether the document describes the
 * recording it claims to. A model that invents a scene at 400 seconds of a
 * 90-second video has not made a formatting mistake, and accepting it would put
 * a clip of nothing into the timeline.
 */
export function parseEdl(raw: string, durationSeconds?: number): Edl {
  let parsed: unknown;
  try {
    parsed = extractJsonObject(raw);
  } catch (error) {
    throw new ProviderError(`unparseable JSON: ${(error as Error).message}`);
  }

  const result = edlSchema.safeParse(parsed);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new ProviderError(`failed validation: ${first?.path.join(".") || "document"} ${first?.message ?? ""}`.trim());
  }

  const edl = result.data;

  // An empty scene list is accepted on purpose.
  //
  // It is what a careful model returns for a recording with nothing said in it,
  // and that is a true answer rather than a broken one. Treating it as invalid
  // failed the whole ingest of a silent screen capture — and spent a retry
  // asking the model to reconsider a fact about the file. What to do with a
  // narration-less recording is the pipeline's decision; this only judges
  // whether the document is usable.

  if (durationSeconds && durationSeconds > 0) {
    // A little slack: transcripts routinely end a fraction after the last frame.
    const limit = durationSeconds + 1;
    const stray = edl.scenes.find((scene) => scene.source.start >= limit || scene.source.end > limit);
    if (stray) {
      throw new ProviderError(
        `scene "${stray.id}" runs to ${stray.source.end.toFixed(1)}s of a ${durationSeconds.toFixed(1)}s recording`,
      );
    }
  }

  return edl;
}
