import OpenAI from "openai";
import {
  ProviderError,
  type AIProviderCapabilities,
  type CutInput,
  type Edl,
  type EditorInput,
  type GeneratedScript,
  type ChosenCut,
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
  buildCutPrompt,
  buildEditorContext,
  buildScriptPrompt,
} from "./prompt.js";
import { parseCuts, parseScript } from "./anthropic.js";
import { captureAiGeneration } from "../ai-observability.js";
import { parseEdl, parseWithRetry } from "./validate.js";

/**
 * One account, many models.
 *
 * OpenRouter speaks the OpenAI wire protocol, so this reuses that SDK rather
 * than hand-rolling a client — but it is a separate adapter, not a flag on the
 * OpenAI one. The differences that matter are real: the model id carries a
 * vendor prefix, structured-output support varies by model rather than by
 * account, and what a model can be fed has to be discovered instead of assumed.
 *
 * Deliberately only does the language work. Transcription and speech are not
 * chat completions, and routing them here because one key happens to exist
 * would produce a pipeline that half-works in ways that are hard to see.
 */
const BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_SCRIPT_MODEL = "anthropic/claude-sonnet-4.5";

export class OpenRouterScriptProvider implements ScriptProvider {
  readonly name = "openrouter";
  readonly capabilities: AIProviderCapabilities = { text: true, image: false, video: false, audio: false };

  private readonly client: OpenAI;
  private readonly model: string;
  private readonly apiKey: string;

  constructor(apiKey: string, model = process.env.OPENROUTER_SCRIPT_MODEL ?? DEFAULT_SCRIPT_MODEL) {
    if (!apiKey) throw new ProviderError("No OpenRouter key is configured");
    this.apiKey = apiKey;
    this.model = model;
    this.client = new OpenAI({
      apiKey,
      baseURL: BASE_URL,
      // OpenRouter attributes traffic by these; they are not credentials.
      defaultHeaders: { "HTTP-Referer": "https://github.com/veyso", "X-Title": "Veyso" },
    });
  }

  async generateScript(input: ScriptInput): Promise<GeneratedScript> {
    const completion = await this.complete(
      scriptSystemPrompt(input),
      buildScriptPrompt(input),
      { name: "script", schema: SCRIPT_JSON_SCHEMA },
      input.signal,
    );
    return {
      ...parseScript(completion.text),
      usage: { model: this.model, inputTokens: completion.inputTokens, outputTokens: completion.outputTokens },
    };
  }

  async generateEditDecisionList(input: EditorInput): Promise<Edl> {
    let usage: Edl["usage"];
    const edl = await parseWithRetry(
      "edit decision list",
      async (retrying) => {
        const completion = await this.complete(
          scriptSystemPrompt(input) + EDL_SYSTEM_SUFFIX,
          buildEditorContext(input) + buildScriptPrompt(input),
          { name: "edl", schema: EDL_JSON_SCHEMA },
          input.signal,
          retrying,
        );
        usage = { model: this.model, inputTokens: completion.inputTokens, outputTokens: completion.outputTokens };
        return completion.text;
      },
      (raw) => parseEdl(raw, input.durationSeconds),
    );
    return { ...edl, usage };
  }

  async planCuts(input: CutInput): Promise<{ remove: ChosenCut[]; usage?: Edl["usage"] }> {
    const completion = await this.complete(
      CUT_SYSTEM_PROMPT,
      buildCutPrompt(input),
      { name: "cuts", schema: CUT_JSON_SCHEMA },
      input.signal,
    );
    return {
      remove: parseCuts(completion.text),
      usage: { model: this.model, inputTokens: completion.inputTokens, outputTokens: completion.outputTokens },
    };
  }

  private async complete(
    system: string,
    user: string,
    format: { name: string; schema: unknown },
    signal?: AbortSignal,
    retrying = false,
  ): Promise<{ text: string; inputTokens?: number; outputTokens?: number }> {
    const startedAt = Date.now();
    try {
      const completion = await this.client.chat.completions.create(
        {
          model: this.model,
          response_format: {
            type: "json_schema",
            json_schema: { name: format.name, schema: format.schema as Record<string, unknown>, strict: true },
          },
          messages: [
            { role: "system", content: system },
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
        { signal },
      );
      const choice = completion.choices[0];
      if (choice?.message?.refusal) throw new ProviderError("The model declined this request");
      const text = choice?.message?.content ?? "";
      captureAiGeneration({
        provider: "openrouter",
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
        inputTokens: completion.usage?.prompt_tokens,
        outputTokens: completion.usage?.completion_tokens,
        latencySeconds: (Date.now() - startedAt) / 1000,
      });
      return {
        text,
        inputTokens: completion.usage?.prompt_tokens,
        outputTokens: completion.usage?.completion_tokens,
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof OpenAI.APIError) {
        throw new ProviderError(
          `OpenRouter request failed (${error.status ?? "network"})`,
          (error.status ?? 500) >= 500,
        );
      }
      throw new ProviderError("OpenRouter request failed");
    }
  }

  /**
   * What the chosen model can actually be fed.
   *
   * Asked rather than assumed. OpenRouter fronts hundreds of models and only
   * some take images; a text-only model handed a description of frames answers
   * anyway, confidently and without having seen anything. Checking first turns
   * that into a message the user can act on.
   */
  static async capabilitiesFor(apiKey: string, model: string, signal?: AbortSignal): Promise<AIProviderCapabilities> {
    const response = await fetch(`${BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    });
    if (!response.ok) throw new ProviderError(`OpenRouter replied ${response.status}.`);

    const body = (await response.json()) as {
      data?: { id?: string; architecture?: { input_modalities?: string[] } }[];
    };
    const entry = body.data?.find((candidate) => candidate.id === model);
    if (!entry) throw new ProviderError(`OpenRouter does not offer a model called "${model}".`);

    const modalities = entry.architecture?.input_modalities ?? ["text"];
    return {
      text: modalities.includes("text"),
      image: modalities.includes("image"),
      video: modalities.includes("video"),
      audio: modalities.includes("audio"),
    };
  }

  /**
   * Checked against `/key`, not `/models`.
   *
   * The models list is public: it answers 200 for a key that is pure nonsense,
   * so testing against it proved only that OpenRouter was up. `/key` reports
   * what the *presented credential* can do, which is the question being asked.
   */
  async testConnection(signal?: AbortSignal): Promise<void> {
    const response = await fetch(`${BASE_URL}/key`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
      signal,
    });
    if (response.status === 401 || response.status === 403) throw new ProviderError("OpenRouter rejected that key.");
    if (!response.ok) throw new ProviderError(`OpenRouter replied ${response.status}.`);
  }
}
