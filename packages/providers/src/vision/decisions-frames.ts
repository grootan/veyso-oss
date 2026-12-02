import { readFile } from "node:fs/promises";
import { type FrameJudgement, type FrameScore } from "@veyso/core";
import { DECISIONS_MODEL, postDecisions, type DecisionsRequestOptions } from "../llm/decisions-request.js";

/**
 * Looks at three consecutive seconds of a recording and says whether the
 * screen is waiting on something, and whether it is standing still.
 *
 * Two narrow questions rather than one broad one. On the transcript prototype a
 * single "is this dead time" swung from 64% to 27% on the same wait between
 * runs; two plain predicates, combined in code, did not. Three frames rather
 * than one because a single picture cannot show whether anything changes.
 */

export const FRAME_QUESTIONS = [
  {
    type: "predicate",
    name: "waiting",
    instructions:
      "The screen shows something loading, processing, uploading, rendering or saving — a spinner, progress bar or status message — and the person is waiting for it.",
  },
  {
    type: "predicate",
    name: "still",
    instructions: "Nothing on screen changes between these frames: no typing, no pointer movement, no new content.",
  },
] as const;

export interface FrameVerdict {
  waiting: number | null;
  still: number | null;
  inputTokens: number;
}

interface Answer {
  type: string;
  name?: string;
  probability?: unknown;
}

export class DecisionsFrameJudge {
  readonly model: string;
  private readonly request: Pick<DecisionsRequestOptions, "maxAttempts" | "sleep">;

  constructor(
    private readonly apiKey: string,
    options: { model?: string } & Pick<DecisionsRequestOptions, "maxAttempts" | "sleep"> = {},
  ) {
    this.model = options.model?.trim() || DECISIONS_MODEL;
    this.request = { maxAttempts: options.maxAttempts, sleep: options.sleep };
  }

  async judge(framePaths: readonly string[], spoken: string): Promise<FrameVerdict> {
    const images = await Promise.all(
      framePaths.map(async (path) => ({
        type: "input_image",
        image_url: `data:image/jpeg;base64,${(await readFile(path)).toString("base64")}`,
      })),
    );
    const context = spoken.trim() ? `Said over these frames: "${spoken.trim()}"` : "Nothing is said over these frames.";
    // A long recording is hundreds of these; one rate limit should slow it
    // down, not throw the whole judgement away. The retries live in the shared
    // request.
    const parsed = await postDecisions<{ answers?: Answer[]; usage?: { input_tokens?: number } } | null>(
      this.apiKey,
      {
        model: this.model,
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: `Consecutive frames of a screen recording, one second apart, in order. ${context}`,
              },
              ...images,
            ],
          },
        ],
        questions: FRAME_QUESTIONS,
      },
      this.request,
    );
    // The saved judgement only accepts 0 to 1, and one value outside it makes
    // the whole paid run unreadable. A hair over is rounding, so it is clamped;
    // anything that is not a finite number is no answer.
    const read = (name: string) => {
      const found = parsed?.answers?.find((answer) => answer.type === "predicate" && answer.name === name);
      const probability = found?.probability;
      return typeof probability === "number" && Number.isFinite(probability)
        ? Math.min(1, Math.max(0, probability))
        : null;
    };
    return { waiting: read("waiting"), still: read("still"), inputTokens: Number(parsed?.usage?.input_tokens) || 0 };
  }
}

/**
 * Judges a recording one second at a time.
 *
 * Every second is asked about separately, with its neighbours either side so
 * the model can see whether anything moves. The answers are saved raw: what
 * counts as dead, and how the dead seconds group into cuts, is decided later by
 * `planFrameCuts`, so none of that ever needs these requests made again.
 */

const CONCURRENCY = 8;

/** The frames shown for second `at`: it and its neighbours, shifted inward at the ends. */
export function windowFor(at: number, count: number): number[] {
  if (count <= 3) return Array.from({ length: count }, (_, index) => index);
  const from = Math.max(0, Math.min(at - 1, count - 3));
  return [from, from + 1, from + 2];
}

/** What was said within a second and a half of `at`, so a still screen being explained reads as one. */
export function spokenAround(at: number, segments: readonly { start: number; end: number; text: string }[]): string {
  return segments
    .filter((segment) => segment.start < at + 1.5 && segment.end > at - 1.5)
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join(" ");
}

/** Carries the tokens already spent, because the requests that succeeded before a failure were still billed and must reach the usage ledger. */
export class FrameJudgingError extends Error {
  constructor(
    message: string,
    readonly inputTokens: number,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "FrameJudgingError";
  }
}

export async function judgeRecording(input: {
  frames: readonly string[];
  segments: readonly { start: number; end: number; text: string }[];
  judge: { model: string; judge(paths: readonly string[], spoken: string): Promise<FrameVerdict> };
  concurrency?: number;
  /**
   * Called after each second is answered. Answering `false` means the job was
   * cancelled: no new second is started, and the run fails like any other so
   * nothing partial is saved.
   */
  onProgress?: (done: number, total: number) => boolean | void | Promise<boolean | void>;
}): Promise<{ judgement: FrameJudgement; inputTokens: number }> {
  const seconds: FrameScore[] = new Array(input.frames.length);
  let inputTokens = 0;
  let next = 0;
  let done = 0;
  let failed = false;
  let firstError: unknown;

  // A small pool. After the first failure no new second is started, though
  // requests already in flight finish and are counted. The caller saves nothing
  // rather than a judgement with holes it cannot see.
  const worker = async () => {
    while (!failed && next < input.frames.length) {
      const at = next++;
      const paths = windowFor(at, input.frames.length).map((index) => input.frames[index]);
      try {
        const verdict = await input.judge.judge(paths, spokenAround(at, input.segments));
        inputTokens += verdict.inputTokens;
        seconds[at] = { at, waiting: verdict.waiting, still: verdict.still };
        done += 1;
        if ((await input.onProgress?.(done, input.frames.length)) === false) {
          throw new Error("Frame judging was cancelled");
        }
      } catch (error) {
        if (!failed) firstError = error;
        failed = true;
        return;
      }
    }
  };
  await Promise.allSettled(
    Array.from({ length: Math.min(input.concurrency ?? CONCURRENCY, input.frames.length) }, worker),
  );

  if (failed) {
    const message = firstError instanceof Error ? firstError.message : String(firstError);
    throw new FrameJudgingError(message, inputTokens, firstError);
  }
  return { judgement: { version: 1, model: input.judge.model, seconds }, inputTokens };
}
