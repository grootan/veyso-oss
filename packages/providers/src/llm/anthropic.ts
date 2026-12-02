import Anthropic from "@anthropic-ai/sdk";

/**
 * The model the script runs on when nobody has chosen one.
 *
 * Exported so the settings endpoint can name it: a picker offering "Default
 * script model" without saying which model that is withholds the one fact you
 * need to decide whether to override it.
 */
export const DEFAULT_SCRIPT_MODEL = "claude-opus-5";
import {
  ProviderError,
  generatedScriptSchema,
  type CutInput,
  type Edl,
  type EditorInput,
  type GeneratedScript,
  type ChosenCut,
  type ChosenWindow,
  type NarrationWindowInput,
  type ScriptInput,
  type ScriptProvider,
} from "@veyso/core";
import {
  CUT_JSON_SCHEMA,
  CUT_SYSTEM_PROMPT,
  EDL_JSON_SCHEMA,
  EDL_SYSTEM_SUFFIX,
  SCRIPT_JSON_SCHEMA,
  scriptSystemPrompt,
  WINDOW_JSON_SCHEMA,
  WINDOW_SYSTEM_PROMPT,
  buildCutPrompt,
  buildEditorContext,
  buildWindowPrompt,
  buildScriptPrompt,
  extractJsonObject,
} from "./prompt.js";
import { captureAiGeneration } from "../ai-observability.js";
import { parseEdl, parseWithRetry } from "./validate.js";

export class AnthropicScriptProvider implements ScriptProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(apiKey: string, model = process.env.ANTHROPIC_MODEL ?? DEFAULT_SCRIPT_MODEL) {
    if (!apiKey) throw new ProviderError("ANTHROPIC_API_KEY is not configured");
    this.client = new Anthropic({ apiKey });
    this.model = model;
  }

  async generateScript(input: ScriptInput): Promise<GeneratedScript> {
    const startedAt = Date.now();
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create(
        {
          model: this.model,
          max_tokens: 16000,
          system: scriptSystemPrompt(input),
          output_config: { format: { type: "json_schema", schema: SCRIPT_JSON_SCHEMA } },
          messages: [{ role: "user", content: buildScriptPrompt(input) }],
        },
        { signal: input.signal },
      );
    } catch (error) {
      throw toProviderError(error);
    }

    if (response.stop_reason === "refusal") {
      throw new ProviderError("The model declined to rewrite this transcript");
    }

    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");

    captureAiGeneration({
      provider: "anthropic",
      model: this.model,
      input: [
        { role: "system", content: scriptSystemPrompt(input) },
        { role: "user", content: buildScriptPrompt(input) },
      ],
      output: [{ role: "assistant", content: text }],
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
      latencySeconds: (Date.now() - startedAt) / 1000,
    });

    // Structured outputs make well-formed JSON very likely but not guaranteed —
    // the response is still parsed defensively and validated against our schema.
    return {
      ...parseScript(text),
      usage: {
        model: this.model,
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
      },
    };
  }

  async generateEditDecisionList(input: EditorInput): Promise<Edl> {
    const system = scriptSystemPrompt(input) + EDL_SYSTEM_SUFFIX;
    const user = buildEditorContext(input) + buildScriptPrompt(input);
    let usage: Edl["usage"];

    const edl = await parseWithRetry(
      "edit decision list",
      async (retrying) => {
        const startedAt = Date.now();
        let response: Anthropic.Message;
        try {
          response = await this.client.messages.create(
            {
              model: this.model,
              max_tokens: 16000,
              system,
              output_config: { format: { type: "json_schema", schema: EDL_JSON_SCHEMA } },
              messages: [
                { role: "user", content: user },
                ...(retrying
                  ? [
                      {
                        role: "user" as const,
                        content: "Your previous reply could not be used. Return only JSON matching the schema.",
                      },
                    ]
                  : []),
              ],
            },
            { signal: input.signal },
          );
        } catch (error) {
          throw toProviderError(error);
        }

        if (response.stop_reason === "refusal") {
          throw new ProviderError("the model declined to edit this transcript");
        }
        usage = {
          model: this.model,
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
        };
        const text = response.content
          .filter((block): block is Anthropic.TextBlock => block.type === "text")
          .map((block) => block.text)
          .join("");
        captureAiGeneration({
          provider: "anthropic",
          model: this.model,
          input: [
            { role: "system", content: system },
            { role: "user", content: user },
            ...(retrying
              ? [
                  {
                    role: "user",
                    content: "Your previous reply could not be used. Return only JSON matching the schema.",
                  },
                ]
              : []),
          ],
          output: [{ role: "assistant", content: text }],
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
          latencySeconds: (Date.now() - startedAt) / 1000,
        });
        return text;
      },
      (raw) => parseEdl(raw, input.durationSeconds),
    );

    return { ...edl, usage };
  }

  async planCuts(input: CutInput): Promise<{ remove: ChosenCut[]; usage?: GeneratedScript["usage"] }> {
    const startedAt = Date.now();
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create(
        {
          model: this.model,
          max_tokens: 4000,
          system: CUT_SYSTEM_PROMPT,
          output_config: { format: { type: "json_schema", schema: CUT_JSON_SCHEMA } },
          messages: [{ role: "user", content: buildCutPrompt(input) }],
        },
        { signal: input.signal },
      );
    } catch (error) {
      throw toProviderError(error);
    }

    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");

    captureAiGeneration({
      provider: "anthropic",
      model: this.model,
      input: [
        { role: "system", content: CUT_SYSTEM_PROMPT },
        { role: "user", content: buildCutPrompt(input) },
      ],
      output: [{ role: "assistant", content: text }],
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
      latencySeconds: (Date.now() - startedAt) / 1000,
    });

    return {
      remove: parseCuts(text),
      usage: {
        model: this.model,
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
      },
    };
  }

  async chooseNarrationWindows(
    input: NarrationWindowInput,
  ): Promise<{ windows: ChosenWindow[]; usage?: GeneratedScript["usage"] }> {
    const startedAt = Date.now();
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create(
        {
          model: this.model,
          max_tokens: 4000,
          system: WINDOW_SYSTEM_PROMPT,
          output_config: { format: { type: "json_schema", schema: WINDOW_JSON_SCHEMA } },
          messages: [{ role: "user", content: buildWindowPrompt(input) }],
        },
        { signal: input.signal },
      );
    } catch (error) {
      throw toProviderError(error);
    }

    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");

    captureAiGeneration({
      provider: "anthropic",
      model: this.model,
      input: [
        { role: "system", content: WINDOW_SYSTEM_PROMPT },
        { role: "user", content: buildWindowPrompt(input) },
      ],
      output: [{ role: "assistant", content: text }],
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
      latencySeconds: (Date.now() - startedAt) / 1000,
    });

    return {
      windows: parseWindows(text),
      usage: {
        model: this.model,
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
      },
    };
  }
}

function toProviderError(error: unknown): ProviderError {
  if (error instanceof Anthropic.RateLimitError) {
    return new ProviderError("Anthropic rate limit reached", true);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError("Could not reach the Anthropic API", true);
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 500;
    return new ProviderError(`Anthropic request failed (${status})`, status >= 500);
  }
  return new ProviderError("Anthropic request failed");
}

/** Shared by every LLM provider: never trust model JSON, always validate. */
export function parseScript(raw: string): GeneratedScript {
  let parsed: unknown;
  try {
    parsed = extractJsonObject(raw);
  } catch (error) {
    throw new ProviderError(`Model returned unparseable JSON: ${(error as Error).message}`);
  }
  // An empty scene list is a real answer, not a malformed one: it is what a
  // careful model returns when the recording contains no speech to narrate.
  // The schema requires at least one scene, so without this the honest reply
  // is reported as a validation failure — and the user is told the model
  // misbehaved when in fact their recording is silent. Models that invent a
  // scene here look better only because they made something up.
  if (
    Array.isArray((parsed as { scenes?: unknown[] })?.scenes) &&
    (parsed as { scenes: unknown[] }).scenes.length === 0
  ) {
    throw new ProviderError("There is no speech in this recording to write a script from.");
  }

  const result = generatedScriptSchema.safeParse(parsed);
  if (!result.success) {
    throw new ProviderError("Model returned a script that failed validation", false, result.error.flatten());
  }
  return result.data;
}

/**
 * Reads a cut plan out of a model response.
 *
 * Deliberately lenient about the answer and strict about the ranges. A
 * malformed reply here should not fail the job — the caller falls back to the
 * heuristic and the user gets a worse cut rather than an error — but a range
 * that is backwards, inverted or nonsensical must never reach a timeline.
 */
export function parseCuts(raw: string): ChosenCut[] {
  let parsed: unknown;
  try {
    parsed = extractJsonObject(raw);
  } catch {
    return [];
  }

  const remove = (parsed as { remove?: unknown })?.remove;
  if (!Array.isArray(remove)) return [];

  return remove
    .map((entry) => entry as Partial<ChosenCut>)
    .filter((entry): entry is ChosenCut => typeof entry.id === "string" && entry.id.length > 0)
    .map((entry) => ({ id: entry.id, reason: typeof entry.reason === "string" ? entry.reason.slice(0, 400) : "" }));
}

/**
 * Reads a set of window choices out of a model response.
 *
 * Lenient in the same way `parseCuts` is, and for the same reason: the caller
 * falls back to the arithmetic window for any scene that does not come back
 * usable, so a malformed reply costs a worse cut rather than a failed job.
 * Whether each id was actually offered is checked by the caller, which is the
 * only place that knows what it sent.
 */
export function parseWindows(raw: string): ChosenWindow[] {
  let parsed: unknown;
  try {
    parsed = extractJsonObject(raw);
  } catch {
    return [];
  }

  const windows = (parsed as { windows?: unknown })?.windows;
  if (!Array.isArray(windows)) return [];

  return windows
    .map((entry) => entry as Partial<ChosenWindow>)
    .filter(
      (entry): entry is ChosenWindow =>
        typeof entry.sceneId === "string" &&
        entry.sceneId.length > 0 &&
        // Shape only. Whether the range is usable against the scene it names is
        // the caller's question, because only the caller knows the scene.
        typeof entry.start === "number" &&
        typeof entry.end === "number",
    )
    .map((entry) => ({
      sceneId: entry.sceneId,
      start: entry.start,
      end: entry.end,
      reason: typeof entry.reason === "string" ? entry.reason.slice(0, 400) : "",
      // A missing or silly confidence reads as "no opinion" rather than as
      // certainty, so the reviewer is sent to that row rather than past it.
      confidence: typeof entry.confidence === "number" ? Math.min(1, Math.max(0, entry.confidence)) : 0.5,
    }));
}
