import Anthropic from "@anthropic-ai/sdk";
import {
  ProviderError,
  applyLaunchLogo,
  buildLaunchNarrationPrompt,
  buildLaunchPagePrompt,
  buildLaunchRevisionPrompt,
  checkGeneratedPage,
  launchBriefSystemPrompt,
  launchNarrationSystemPrompt,
  launchRevisionSystemPrompt,
  launchBriefSchema,
  launchNarrationSchema,
  launchPageSystemPrompt,
  launchWordBudget,
  trimSectionsToBudget,
  launchRetryMessage,
  launchStyles,
  launchTemplates,
  type LaunchBrief,
  type LaunchPromptInput,
  type LaunchStyle,
  type PageProblem,
} from "@veyso/core";
import { captureAiGeneration } from "../ai-observability.js";
import { toProviderError } from "./errors.js";

/**
 * The model that writes a launch video, pinned.
 *
 * Every other provider here takes its model from the environment, which is
 * right for them: a deployment may want to move the script onto something
 * cheaper or newer and that is a decision it is entitled to make.
 *
 * This one must not follow. A workspace that set `ANTHROPIC_MODEL` to a small
 * model would silently start producing worse launch videos, and nothing about
 * the output would say why — the page would still be valid, still render, and
 * just be duller. That is the worst kind of regression, so the model is a
 * constant and there is no way to override it.
 */
export const LAUNCH_PAGE_MODEL = "claude-opus-5-5";

/**
 * Enough for the thinking *and* the page.
 *
 * `max_tokens` covers both, and this task engages extended thinking heavily —
 * a census of a real reply came back `[thinking, text]` with roughly 21,000
 * tokens of thinking before the page began. At 32,000 the page was still being
 * written when the budget ran out, every time, and the whole generation was
 * thrown away.
 *
 * So this is not "a big page" — it is a thinking budget plus a page budget.
 * The page itself is around 20,000 tokens; the rest is the model working out
 * what to draw, which is the part that makes the film worth watching and is
 * not worth economising on.
 */
const MAX_TOKENS = 64_000;

/**
 * One retry, not more.
 *
 * The retry exists because it is cheap to tell the model exactly what it got
 * wrong and very likely to work. A second one is not: by then the failure is
 * not a slip, and Veyso is paying for this on behalf of an account that has
 * not spent anything. The fallback composition is a better use of the money.
 */
const MAX_ATTEMPTS = 2;

/**
 * What one model call cost, reported as soon as the response arrives.
 *
 * A callback rather than a field on the result, because a call is billed
 * whether or not its answer is then accepted: a narration that is not valid
 * JSON, or a page the sweep rejects, still spent its tokens. Reporting before
 * the answer is judged is the only way the ledger sees those.
 */
export type LaunchUsage = { model: string; inputTokens?: number; outputTokens?: number };
export type OnLaunchUsage = (usage: LaunchUsage) => void;

const reportUsage = (onUsage: OnLaunchUsage | undefined, response: Anthropic.Message) =>
  onUsage?.({
    model: LAUNCH_PAGE_MODEL,
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
  });

export interface LaunchPage {
  html: string;
  /** Which attempt produced it, for the log that explains a slow signup. */
  attempts: number;
  /** What the first attempt got wrong, when it got something wrong. */
  corrected: PageProblem[];
  usage: { model: string; inputTokens?: number; outputTokens?: number };
}

export interface LaunchAttempt {
  attempt: number;
  html: string;
  problems: PageProblem[];
  /**
   * Why the model stopped.
   *
   * `max_tokens` here means a page cut off mid-element, which fails validation
   * for whatever happens to be missing rather than for the reason it actually
   * failed — a truncated page is usually reported as "defines no render(t)",
   * which sends a retry chasing the wrong thing.
   */
  stopReason: string | null;
  /**
   * The kinds of block the reply was made of.
   *
   * Worth recording because the token count and the text length disagreed
   * wildly — 32,000 output tokens for 9,124 characters — and only the block
   * types say where the rest went.
   */
  blocks: string[];
  /** Before the fence was stripped, so a stripping bug is distinguishable. */
  rawLength: number;
  outputTokens?: number;
}

export class AnthropicLaunchProvider {
  readonly name = "anthropic-launch";
  private readonly client: Anthropic;

  /** No model parameter. See `LAUNCH_PAGE_MODEL`. */
  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError("ANTHROPIC_API_KEY is not configured");
    this.client = new Anthropic({ apiKey });
  }

  /**
   * `onAttempt` is called with every page, valid or not.
   *
   * A page that fails twice is thrown away and the fallback composition runs
   * instead — which is the right behaviour and leaves nothing to look at. This
   * happens on a background job during somebody's signup, so the rejected page
   * is the only evidence of why, and it has to escape before it is discarded.
   */
  /** The voice over the film. See `writeLaunchNarrationWith`. */
  async writeLaunchNarration(
    input: LaunchPromptInput & { seconds: number; modelId: string; signal?: AbortSignal; onUsage?: OnLaunchUsage },
  ): Promise<{ script: string }> {
    return writeLaunchNarrationWith(this.client, input);
  }

  /** A customer's chat message, turned into the next version. See `writeLaunchRevisionWith`. */
  async writeLaunchRevision(input: Parameters<typeof writeLaunchRevisionWith>[1]): Promise<LaunchRevision> {
    return writeLaunchRevisionWith(this.client, input);
  }

  /** The fallback tier. See `writeLaunchBriefWith`. */
  async writeLaunchBrief(
    input: LaunchPromptInput & { signal?: AbortSignal; onUsage?: OnLaunchUsage },
  ): Promise<LaunchBrief> {
    return writeLaunchBriefWith(this.client, input);
  }

  async writeLaunchPage(
    input: LaunchPromptInput & {
      signal?: AbortSignal;
      /** Every attempt's tokens, including attempts whose page is rejected. */
      onUsage?: OnLaunchUsage;
      onAttempt?: (attempt: LaunchAttempt) => void;
      /**
       * A second opinion on a page that passed the rules.
       *
       * Validation is static — it reads the page. It cannot know the page
       * throws at 20.3 seconds because an index ran past an array, and that
       * fault is invisible until something asks for that moment. So a caller
       * that can actually exercise the page hands back what it found, and the
       * retry treats it exactly like a broken rule: specific, and worth one
       * correction.
       */
      verify?: (html: string) => Promise<PageProblem[]>;
      /** Only a diagnostic would set this. See `MAX_ATTEMPTS`. */
      maxAttempts?: number;
    },
  ): Promise<LaunchPage> {
    const maxAttempts = input.maxAttempts ?? MAX_ATTEMPTS;
    const system = launchPageSystemPrompt();
    const first = buildLaunchPagePrompt(input);

    // The conversation is carried across the retry rather than restarted. The
    // model needs to see its own page to correct it, and re-sending the brief
    // alone would get a different page with a different set of faults.
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: first }];
    let corrected: PageProblem[] = [];
    let inputTokens = 0;
    let outputTokens = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const startedAt = Date.now();
      let response: Anthropic.Message;
      try {
        /**
         * Streamed, and not for progress.
         *
         * The SDK refuses a non-streaming request whose `max_tokens` could
         * take it past ten minutes, and a whole motion graphic page needs a
         * budget that large. `finalMessage()` waits for the assembled message,
         * so nothing downstream has to know this arrived in pieces.
         */
        response = await this.client.messages
          .stream({ model: LAUNCH_PAGE_MODEL, max_tokens: MAX_TOKENS, system, messages }, { signal: input.signal })
          .finalMessage();
      } catch (error) {
        throw toProviderError(error);
      }

      if (response.stop_reason === "refusal") {
        throw new ProviderError("The model declined to write this launch video");
      }

      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("");

      inputTokens += response.usage?.input_tokens ?? 0;
      outputTokens += response.usage?.output_tokens ?? 0;
      reportUsage(input.onUsage, response);

      captureAiGeneration({
        provider: "anthropic",
        model: LAUNCH_PAGE_MODEL,
        input: [
          { role: "system", content: system },
          ...messages.map((one) => ({ role: one.role, content: String(one.content) })),
        ],
        output: [{ role: "assistant", content: text }],
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
        latencySeconds: (Date.now() - startedAt) / 1000,
      });

      const html = stripFence(text);

      /**
       * A cut-off page is reported as cut off.
       *
       * Validation would otherwise describe whatever the missing tail happened
       * to contain — a page truncated before its `render` is reported as
       * defining no `render`, which is true and useless: the model wrote one,
       * and a retry telling it otherwise sends it chasing a fault that is not
       * there. This has to be decided before the rules run.
       */
      const check =
        response.stop_reason === "max_tokens"
          ? {
              ok: false,
              problems: [
                {
                  rule: "truncated",
                  reason: `The page was cut off after ${MAX_TOKENS} output tokens — it is incomplete, not incorrect. Write a shorter page: fewer elements, tighter code, and no repetition between sections. Spend less time deliberating and more of the budget on the page itself.`,
                },
              ],
            }
          : checkGeneratedPage(html);
      // Before the callback, so what is reported is what actually decided the
      // attempt rather than only what the static rules saw.
      const runtime = check.ok && input.verify ? await input.verify(html) : [];

      input.onAttempt?.({
        attempt,
        html,
        problems: check.ok ? runtime : check.problems,
        stopReason: response.stop_reason ?? null,
        blocks: response.content.map((block) => block.type),
        rawLength: text.length,
        outputTokens: response.usage?.output_tokens,
      });

      if (check.ok && runtime.length === 0) {
        return {
          // The mark goes in last, so the model never sees several kilobytes
          // of base64 and never has to reproduce it.
          html: applyLaunchLogo(html, input.logo),
          attempts: attempt,
          corrected,
          usage: { model: LAUNCH_PAGE_MODEL, inputTokens, outputTokens },
        };
      }

      const problems = check.ok ? runtime : check.problems;

      if (attempt === maxAttempts) {
        throw new ProviderError(
          `The generated launch page could not be rendered: ${problems.map((problem) => problem.reason).join(" ")}`,
          false,
          problems,
        );
      }

      corrected = problems;
      messages.push({ role: "assistant", content: text }, { role: "user", content: launchRetryMessage(problems) });
    }

    // Unreachable: the loop either returns or throws on its last attempt.
    throw new ProviderError("The generated launch page could not be rendered");
  }
}

/**
 * A markdown fence around the page, removed.
 *
 * The system prompt asks for the bare page and usually gets it. "Usually" is
 * not a thing to build on when the cost of being wrong is a whole generation
 * thrown away over three backticks.
 */
export function stripFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:html)?\s*\n([\s\S]*?)\n?```$/i.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
}

/* ── The fallback: a brief, not a page ─────────────────────────────── */

/**
 * The floor under the feature.
 *
 * When the page path fails twice, this asks for something far smaller: the
 * words, in a fixed shape, which Veyso's own hand-built compositions then
 * draw. It can fail for almost none of the reasons the page can — there is no
 * model-written code to throw, nothing to truncate at 42KB, and a schema the
 * API itself enforces.
 *
 * Which makes the two tiers a real pair rather than a formality: the first is
 * ambitious and occasionally does not land, the second is modest and very
 * nearly always does. A signup that ends with no video at all is the outcome
 * worth engineering against.
 */
const LINE = {
  type: "object",
  properties: {
    text: { type: "string", description: "The line, at most 90 characters" },
    accent: { type: "string", description: "A span inside `text`, verbatim, to colour. Optional." },
  },
  required: ["text"],
  additionalProperties: false,
} as const;

export const LAUNCH_BRIEF_JSON_SCHEMA = {
  type: "object",
  properties: {
    style: { type: "string", enum: [...launchStyles] },
    product: {
      type: "object",
      properties: {
        name: { type: "string" },
        tagline: { type: "string", description: "At most 70 characters" },
        url: { type: "string" },
      },
      required: ["name", "tagline", "url"],
      additionalProperties: false,
    },
    hook: { type: "array", items: LINE, minItems: 1, maxItems: 2 },
    problem: { type: "array", items: LINE, minItems: 3, maxItems: 3 },
    turn: LINE,
    steps: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "At most 24 characters" },
          caption: { type: "string", description: "At most 60 characters" },
        },
        required: ["label", "caption"],
        additionalProperties: false,
      },
    },
    proof: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: {
        type: "object",
        properties: {
          stat: { type: "string", description: "Optional, at most 12 characters. Omit rather than invent one." },
          label: { type: "string", description: "At most 44 characters" },
        },
        required: ["label"],
        additionalProperties: false,
      },
    },
    close: { type: "string", description: "At most 50 characters" },
  },
  required: ["style", "product", "hook", "problem", "turn", "steps", "proof", "close"],
  additionalProperties: false,
} as const;

/**
 * Which hand-built look stands in for a template.
 *
 * There are more looks than compositions — a look is a paragraph of art
 * direction and a composition is code — so each one names the nearest thing
 * Veyso can draw without a model. Declared on the template itself rather than
 * guessed here: the person adding a look knows what it resembles, and a
 * lookup table in another package is where that knowledge goes stale.
 */
export function fallbackStyleFor(templateId: string): LaunchStyle {
  const template = launchTemplates.find((one) => one.id === templateId);
  if (template) return template.fallback;
  // An id from nowhere — a look removed since a job was queued. Soft is the
  // least committal of the three.
  return "soft";
}

export async function writeLaunchBriefWith(
  client: Anthropic,
  input: LaunchPromptInput & { signal?: AbortSignal; onUsage?: OnLaunchUsage },
): Promise<LaunchBrief> {
  const response = await client.messages
    .stream(
      {
        model: LAUNCH_PAGE_MODEL,
        max_tokens: 8_000,
        system: launchBriefSystemPrompt,
        output_config: { format: { type: "json_schema", schema: LAUNCH_BRIEF_JSON_SCHEMA } },
        messages: [{ role: "user", content: buildLaunchPagePrompt(input) }],
      },
      { signal: input.signal },
    )
    .finalMessage()
    .catch((error: unknown) => {
      throw toProviderError(error);
    });
  reportUsage(input.onUsage, response);

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProviderError("The fallback brief was not valid JSON");
  }

  // Structured output makes the shape very likely and not certain, and this is
  // the last thing standing between a signup and no video at all.
  const brief = launchBriefSchema.safeParse({ ...(parsed as object), style: fallbackStyleFor(input.template.id) });
  if (!brief.success) {
    throw new ProviderError(`The fallback brief did not validate: ${brief.error.issues[0]?.message ?? "unknown"}`);
  }
  return brief.data;
}

/* ── The voice over it ─────────────────────────────────────────────── */

/**
 * The words somebody hears, written to a budget.
 *
 * A separate call from the page, and small. Two reasons: the page comes back
 * as raw HTML with nowhere to put a structured field, and the fallback film
 * needs narration too — one call that serves both paths is better than a slot
 * in one of them.
 *
 * The budget is the whole difficulty. A launch video's picture is a fixed
 * length that a model already chose, so the voice has to fit the first time —
 * there is no second pass re-measuring scenes the way an ordinary project
 * has. The number comes from how fast the chosen voice actually reads, which
 * varies by thirty per cent across models.
 */
export async function writeLaunchNarrationWith(
  client: Anthropic,
  input: LaunchPromptInput & { seconds: number; modelId: string; signal?: AbortSignal; onUsage?: OnLaunchUsage },
): Promise<{ script: string }> {
  const budget = launchWordBudget(input.seconds, input.modelId);

  const response = await client.messages
    .stream(
      {
        model: LAUNCH_PAGE_MODEL,
        max_tokens: 4_000,
        system: launchNarrationSystemPrompt(budget),
        output_config: {
          format: {
            type: "json_schema",
            schema: {
              type: "object",
              properties: {
                sections: {
                  type: "array",
                  items: { type: "string" },
                  description: `Exactly six parts in order — hook, problem, turn, product, proof, close — at most ${budget} words in all.`,
                },
              },
              required: ["sections"],
              additionalProperties: false,
            },
          },
        },
        messages: [
          {
            role: "user",
            content: buildLaunchNarrationPrompt(input, budget),
          },
        ],
      },
      { signal: input.signal },
    )
    .finalMessage()
    .catch((error: unknown) => {
      throw toProviderError(error);
    });
  reportUsage(input.onUsage, response);

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProviderError("The narration was not valid JSON");
  }

  const narration = launchNarrationSchema.safeParse(parsed);
  if (!narration.success) throw new ProviderError("The narration did not validate");

  return { script: trimSectionsToBudget(narration.data.sections, budget) };
}

export interface LaunchRevision {
  script: string;
  direction: string;
  /** A different look, only when the customer asked for one and it is one we have. */
  templateId: string | null;
  reply: string;
}

/**
 * A customer's chat message, turned into the next version of their film.
 *
 * One call, answered in a fixed shape, so the worker gets the words to speak,
 * directions for the picture and a sentence for the chat together. Its tokens
 * are reported before the answer is judged: a refused or unreadable answer was
 * still billed, and the version that failed must not hide that cost.
 */
export async function writeLaunchRevisionWith(
  client: Anthropic,
  input: LaunchPromptInput & {
    seconds: number;
    modelId: string;
    currentScript: string;
    message: string;
    templateIds: readonly string[];
    signal?: AbortSignal;
    onUsage?: OnLaunchUsage;
  },
): Promise<LaunchRevision> {
  const budget = launchWordBudget(input.seconds, input.modelId);
  const response = await client.messages
    .stream(
      {
        model: LAUNCH_PAGE_MODEL,
        max_tokens: 4_000,
        system: launchRevisionSystemPrompt(budget, input.templateIds),
        output_config: {
          format: {
            type: "json_schema",
            schema: {
              type: "object",
              properties: {
                sections: {
                  type: "array",
                  items: { type: "string" },
                  description: `Exactly six parts in order — hook, problem, turn, product, proof, close — at most ${budget} words in all.`,
                },
                direction: { type: "string" },
                templateId: {
                  type: "string",
                  description: "A look from the offered list, or an empty string to keep the current one.",
                },
                reply: { type: "string" },
              },
              required: ["sections", "direction", "templateId", "reply"],
              additionalProperties: false,
            },
          },
        },
        messages: [
          { role: "user", content: buildLaunchRevisionPrompt(input, budget, input.currentScript, input.message) },
        ],
      },
      { signal: input.signal },
    )
    .finalMessage()
    .catch((error: unknown) => {
      throw toProviderError(error);
    });
  reportUsage(input.onUsage, response);

  if (response.stop_reason === "refusal") throw new ProviderError("The model declined to revise this video");

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
  let parsed: { sections?: unknown; direction?: unknown; templateId?: unknown; reply?: unknown };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProviderError("The change could not be read — please try asking again");
  }
  const sections = Array.isArray(parsed.sections)
    ? parsed.sections.filter((one): one is string => typeof one === "string" && one.trim() !== "")
    : [];
  if (sections.length === 0 || typeof parsed.reply !== "string") {
    throw new ProviderError("The change could not be read — please try asking again");
  }

  return {
    script: trimSectionsToBudget(sections, budget),
    direction: typeof parsed.direction === "string" ? parsed.direction.trim() : "",
    templateId:
      typeof parsed.templateId === "string" && input.templateIds.includes(parsed.templateId) ? parsed.templateId : null,
    reply: parsed.reply.trim(),
  };
}
