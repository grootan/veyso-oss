import OpenAI from "openai";
import {
  ProviderError,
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
import { parseEdl, parseWithRetry } from "./validate.js";
import { captureAiGeneration } from "../ai-observability.js";
import { parseCuts, parseScript } from "./anthropic.js";

export class OpenAIScriptProvider implements ScriptProvider {
  readonly name = "openai";
  private readonly client: OpenAI;
  private readonly model: string;
  /** Set by the last call, so usage survives the retry wrapper. */
  private lastUsage: Edl["usage"];

  constructor(apiKey: string, model = process.env.OPENAI_MODEL ?? "gpt-4o-mini") {
    if (!apiKey) throw new ProviderError("OPENAI_API_KEY is not configured");
    this.client = new OpenAI({ apiKey });
    this.model = model;
  }

  async generateScript(input: ScriptInput): Promise<GeneratedScript> {
    const startedAt = Date.now();
    try {
      const completion = await this.client.chat.completions.create(
        {
          model: this.model,
          // The schema, not merely `json_object`.
          //
          // `json_object` asks for valid JSON and nothing more: the field names
          // and types come only from whatever the prompt implies. A small model
          // duly invented its own shape and returned timestamps as strings,
          // which the validator then rejected — the step failed every time.
          // Sending the same schema the Anthropic path sends makes the shape a
          // constraint on decoding rather than a request.
          response_format: {
            type: "json_schema",
            json_schema: { name: "script", schema: SCRIPT_JSON_SCHEMA, strict: true },
          },
          messages: [
            { role: "system", content: scriptSystemPrompt(input) },
            { role: "user", content: buildScriptPrompt(input) },
          ],
        },
        { signal: input.signal },
      );

      const choice = completion.choices[0];
      if (choice?.message?.refusal) {
        throw new ProviderError("The model declined to rewrite this transcript");
      }

      const text = choice?.message?.content ?? "";
      captureAiGeneration({
        provider: "openai",
        model: this.model,
        input: [
          { role: "system", content: scriptSystemPrompt(input) },
          { role: "user", content: buildScriptPrompt(input) },
        ],
        output: [{ role: "assistant", content: text }],
        inputTokens: completion.usage?.prompt_tokens,
        outputTokens: completion.usage?.completion_tokens,
        latencySeconds: (Date.now() - startedAt) / 1000,
      });
      return {
        ...parseScript(text),
        // The SDK hands these back on every call; discarding them was the only
        // reason the project could not say what it had spent.
        usage: {
          model: this.model,
          inputTokens: completion.usage?.prompt_tokens,
          outputTokens: completion.usage?.completion_tokens,
        },
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof OpenAI.APIError) {
        throw new ProviderError(`OpenAI request failed (${error.status ?? "network"})`, (error.status ?? 500) >= 500);
      }
      throw new ProviderError("OpenAI request failed");
    }
  }

  async generateEditDecisionList(input: EditorInput): Promise<Edl> {
    const system = scriptSystemPrompt(input) + EDL_SYSTEM_SUFFIX;
    const user = buildEditorContext(input) + buildScriptPrompt(input);

    const edl = await parseWithRetry(
      "edit decision list",
      async (retrying) => {
        const startedAt = Date.now();
        const completion = await this.client.chat.completions.create(
          {
            model: this.model,
            response_format: {
              type: "json_schema",
              json_schema: { name: "edl", schema: EDL_JSON_SCHEMA, strict: true },
            },
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
              // Said only on the retry, so the first attempt is not primed to
              // expect trouble it has not had.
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
        const choice = completion.choices[0];
        if (choice?.message?.refusal) throw new ProviderError("the model declined to edit this transcript");
        this.lastUsage = {
          model: this.model,
          inputTokens: completion.usage?.prompt_tokens,
          outputTokens: completion.usage?.completion_tokens,
        };
        const text = choice?.message?.content ?? "";
        captureAiGeneration({
          provider: "openai",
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
        return text;
      },
      (raw) => parseEdl(raw, input.durationSeconds),
    );

    return { ...edl, usage: this.lastUsage };
  }

  async planCuts(input: CutInput): Promise<{ remove: ChosenCut[]; usage?: GeneratedScript["usage"] }> {
    const startedAt = Date.now();
    try {
      const completion = await this.client.chat.completions.create(
        {
          model: this.model,
          response_format: {
            type: "json_schema",
            json_schema: { name: "cuts", schema: CUT_JSON_SCHEMA, strict: true },
          },
          messages: [
            { role: "system", content: CUT_SYSTEM_PROMPT },
            { role: "user", content: buildCutPrompt(input) },
          ],
        },
        { signal: input.signal },
      );

      const choice = completion.choices[0];
      if (choice?.message?.refusal) return { remove: [] };
      const text = choice?.message?.content ?? "";
      captureAiGeneration({
        provider: "openai",
        model: this.model,
        input: [
          { role: "system", content: CUT_SYSTEM_PROMPT },
          { role: "user", content: buildCutPrompt(input) },
        ],
        output: [{ role: "assistant", content: text }],
        inputTokens: completion.usage?.prompt_tokens,
        outputTokens: completion.usage?.completion_tokens,
        latencySeconds: (Date.now() - startedAt) / 1000,
      });

      return {
        remove: parseCuts(text),
        usage: {
          model: this.model,
          inputTokens: completion.usage?.prompt_tokens,
          outputTokens: completion.usage?.completion_tokens,
        },
      };
    } catch (error) {
      if (error instanceof OpenAI.APIError) {
        throw new ProviderError(`OpenAI request failed (${error.status ?? "network"})`, (error.status ?? 500) >= 500);
      }
      throw new ProviderError("OpenAI request failed");
    }
  }
}
