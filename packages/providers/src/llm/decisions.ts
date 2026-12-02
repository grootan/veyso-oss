import {
  ProviderError,
  type ChosenCut,
  type CutCandidate,
  type CutInput,
  type GeneratedScript,
  type ScriptInput,
  type ScriptProvider,
} from "@veyso/core";
import { captureAiGeneration } from "../ai-observability.js";
import { DECISIONS_MODEL, postDecisions, type DecisionsRequestOptions } from "./decisions-request.js";

/**
 * Choosing cuts with OpenAI's Decisions API.
 *
 * Auto-cut already asks a model a multiple-choice question: here are the
 * stretches with nothing said and nothing clicked, which should go? The
 * Decisions API is built for exactly that shape. Each stretch becomes a
 * predicate, and what comes back is a probability rather than a pick — so how
 * much gets cut is a threshold this side owns, tunable against real recordings,
 * instead of whatever a chat model felt like returning.
 *
 * It is also priced for it: input tokens only, nothing for output.
 *
 * One request per stretch, each carrying only that stretch's evidence, and one
 * narrow question. Found by running it on a recording with known answers:
 * every stretch in one shared input, asked a broad "is this dead time" with
 * exceptions attached, scored the same loading spinner 64% on one run and 27%
 * on the next — the only difference being how Gemini had worded the screen.
 * Asked separately whether the stretch is mostly spent waiting, the same
 * spinner scored 89–91% under both wordings and the results table 16%.
 *
 * The guarantees do not move. A stretch can only be removed if it was offered,
 * and it was only offered if nothing was spoken or clicked inside it. The
 * model's whole say is the probability.
 *
 * Called with `fetch` rather than the SDK, like the Gemini adapter: the
 * Decisions endpoint needs a newer `openai` package than this one ships with,
 * and one request shape is not worth a major-version upgrade of a client the
 * transcription and script paths depend on.
 */

/** At or above this, a stretch is cut. A coin flip, until labelled recordings say otherwise. */
const DEFAULT_THRESHOLD = 0.5;

/** Requests in flight at once. A long recording offers forty stretches; forty at once is a rate limit. */
const CONCURRENCY = 5;

/**
 * The question, narrower than "is this dead time".
 *
 * Broader wordings were tried on the same recording and did worse: "a viewer
 * would rather skip this" scored every stretch 65–84%, including the one where
 * a results table needed reading; "only waiting, or nothing new on screen"
 * scored every stretch under 10%, because the description of a wait usually
 * mentions the screen either side of it. Waiting is the case auto-cut most
 * needs to catch, and the one this answers cleanly.
 */
const WAITING = "Most of this silent stretch is spent waiting for something to load, generate, upload or save.";

/** What one stretch's question is asked about: its span, the words either side, and the screen around it. */
function evidenceFor(candidate: CutCandidate, input: CutInput): string {
  const segments = [...input.transcript.segments].sort((a, b) => a.start - b.start);
  const before = [...segments].reverse().find((segment) => segment.end <= candidate.start + 0.01);
  const after = segments.find((segment) => segment.start >= candidate.end - 0.01);
  const screen = (input.visualScenes ?? [])
    .filter((scene) => scene.start < candidate.end && scene.end > candidate.start)
    .slice(0, 2)
    .map((scene) => scene.description);

  return [
    `Silent stretch of a screen recording, ${candidate.start.toFixed(1)}-${candidate.end.toFixed(1)}s ` +
      `(${candidate.duration.toFixed(1)}s). Nothing is said or clicked during it.`,
    before ? `Said just before: "${before.text.trim()}"` : "It starts at the beginning of the recording.",
    after ? `Said just after: "${after.text.trim()}"` : "It runs to the end of the recording.",
    screen.length > 0 ? `On screen around it: ${screen.join(" / ")}` : "What is on screen is not known.",
  ].join("\n");
}

/** `CUT_DECISION_THRESHOLD`, when it is a probability. Anything else is ignored rather than obeyed. */
function threshold(): number {
  const raw = Number(process.env.CUT_DECISION_THRESHOLD);
  return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : DEFAULT_THRESHOLD;
}

interface DecisionAnswer {
  type: string;
  name?: string;
  probability?: number;
}

export class DecisionsCutProvider implements ScriptProvider {
  readonly name = "openai-decisions";
  readonly model: string;

  private readonly request: Pick<DecisionsRequestOptions, "maxAttempts" | "sleep">;

  constructor(
    private readonly apiKey: string,
    model?: string,
    options: Pick<DecisionsRequestOptions, "maxAttempts" | "sleep"> = {},
  ) {
    this.model = model?.trim() || DECISIONS_MODEL;
    this.request = options;
  }

  /** Not a writer. The bundle's cut slot is typed as a script provider; nothing calls this on it. */
  async generateScript(_input: ScriptInput): Promise<GeneratedScript> {
    throw new ProviderError("The Decisions API chooses cuts; it does not write scripts.");
  }

  async planCuts(input: CutInput): Promise<{ remove: ChosenCut[]; usage?: GeneratedScript["usage"] }> {
    const { scores, threshold: cutAt, inputTokens } = await this.scoreCandidates(input);
    const remove: ChosenCut[] = scores
      .filter((entry): entry is { id: string; probability: number } => (entry.probability ?? -1) >= cutAt)
      .map((entry) => ({ id: entry.id, reason: `Dead time (${Math.round(entry.probability * 100)}% sure)` }));

    return { remove, usage: { model: this.model, inputTokens, outputTokens: 0 } };
  }

  /**
   * How sure the model is that each stretch is dead time, cut or not.
   *
   * `planCuts` only needs the ones over the line. Judging whether the line is
   * in the right place needs the rest too — a stretch at 0.48 that plainly
   * should have gone is the evidence for lowering it. Null is a refusal or a
   * missing answer, kept apart from zero so neither reads as "certainly keep".
   */
  async scoreCandidates(input: CutInput): Promise<{
    scores: { id: string; probability: number | null }[];
    threshold: number;
    inputTokens: number;
  }> {
    const results: { probability: number | null; tokens: number }[] = new Array(input.candidates.length);
    let next = 0;
    let failed = false;
    // A small pool rather than Promise.all: the first failure still rejects
    // the whole call, and the worker falls back to timings as it always has.
    // After it no new stretch is started, because every answer still to come
    // would be paid for and then thrown away.
    const workers = Array.from({ length: Math.min(CONCURRENCY, input.candidates.length) }, async () => {
      while (!failed && next < input.candidates.length) {
        const index = next++;
        try {
          results[index] = await this.ask(input, input.candidates[index]);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    });
    await Promise.all(workers);

    return {
      scores: input.candidates.map((candidate, index) => ({
        id: candidate.id,
        probability: results[index].probability,
      })),
      threshold: threshold(),
      inputTokens: results.reduce((total, result) => total + result.tokens, 0),
    };
  }

  private async ask(input: CutInput, candidate: CutCandidate): Promise<{ probability: number | null; tokens: number }> {
    const evidence = evidenceFor(candidate, input);
    const questions = [{ type: "predicate", name: candidate.id, instructions: WAITING }];

    const startedAt = Date.now();
    // Retried there, so one rate limit on one stretch slows the cut down
    // rather than throwing the model's whole answer away for the timings.
    const body = await postDecisions<{ answers?: DecisionAnswer[]; usage?: { input_tokens?: number } } | null>(
      this.apiKey,
      { model: this.model, input: evidence, questions },
      { ...this.request, signal: input.signal },
    );
    const answers = Array.isArray(body?.answers) ? body.answers : [];
    const tokens = Number(body?.usage?.input_tokens) || 0;
    // Only an answer to the question that was asked. A refusal, or anything
    // else, is no answer — kept apart from zero.
    const answer = answers.find((entry) => entry.type === "predicate" && entry.name === candidate.id);
    const probability = typeof answer?.probability === "number" ? answer.probability : Number.NaN;

    captureAiGeneration({
      provider: "openai",
      model: this.model,
      input: [{ role: "user", content: evidence }],
      output: [{ role: "assistant", content: JSON.stringify(answers) }],
      inputTokens: tokens,
      outputTokens: 0,
      latencySeconds: (Date.now() - startedAt) / 1000,
    });

    return { probability: Number.isFinite(probability) ? probability : null, tokens };
  }
}
