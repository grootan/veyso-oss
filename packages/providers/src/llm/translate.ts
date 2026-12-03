import Anthropic from "@anthropic-ai/sdk";
import {
  ProviderError,
  buildTranslationPrompt,
  lineBudget,
  measureLine,
  translationSystemPrompt,
  type Language,
  type LineToTranslate,
  type ScreenText,
} from "@veyso/core";
import { toProviderError } from "./errors.js";

/** Pinned like the launch model: a translation is judged by ear, so it does not drift with the environment. */
export const TRANSLATION_MODEL = "claude-opus-5-5";

export interface TranslatedLine {
  id: string;
  text: string;
}

export interface TranslateInput {
  language: Language;
  productName: string;
  keepAsIs: string[];
  lines: LineToTranslate[];
  /** Words shown on screen, translated in the same call so they match the narration. Absent or empty = none. */
  texts?: ScreenText[];
  signal?: AbortSignal;
  onUsage?: (u: { model: string; inputTokens?: number; outputTokens?: number }) => void;
}

/** Where a sentence ends: full-width and Devanagari marks anywhere, Latin marks only before whitespace or the end ("3.5" is not one). */
function sentenceEnds(line: string): number[] {
  const ends: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (/[。？！।؟]/.test(ch)) ends.push(i + 1);
    else if (/[.!?…]/.test(ch) && (i + 1 === line.length || /\s/.test(line[i + 1]!))) ends.push(i + 1);
  }
  return ends;
}

/**
 * A budget in a prompt is a request, not a guarantee. An over-long line is
 * cut only at a sentence end that leaves at least 60% of the budget; otherwise
 * it is left whole, because voicing speeds it up a little and flags it, and
 * that is better than a translation that silently loses its meaning.
 */
function trimToBudget(text: string, budget: number, language: Language): string {
  const line = text.trim();
  if (measureLine(line, language) <= budget) return line;
  const floor = Math.ceil(0.6 * budget);
  let best = line;
  for (const end of sentenceEnds(line)) {
    const candidate = line.slice(0, end).trim();
    const size = measureLine(candidate, language);
    if (size > budget) break;
    if (size >= floor) best = candidate;
  }
  return best;
}

/** A translated on-screen text as the provider returns it (the stored shape is core's `TranslatedText`). */
export interface TranslatedScreenText {
  id: string;
  text: string;
  /** Longer than its limit; kept whole rather than cut mid-meaning. */
  runsLong: boolean;
}

export function translateLinesWith(client: Anthropic, input: TranslateInput): Promise<TranslatedLine[]> {
  return translateWith(client, input).then((r) => r.lines);
}

/**
 * One call, answered in a fixed shape. Usage is reported before the answer is
 * judged: a refused or unreadable answer was still billed.
 */
export async function translateWith(
  client: Anthropic,
  input: TranslateInput,
): Promise<{ lines: TranslatedLine[]; texts: TranslatedScreenText[] }> {
  const response = await client.messages
    .stream(
      {
        model: TRANSLATION_MODEL,
        max_tokens: 16_000,
        system: translationSystemPrompt(input.language),
        output_config: {
          format: {
            type: "json_schema",
            schema: {
              type: "object",
              properties: {
                lines: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { id: { type: "string" }, text: { type: "string" } },
                    required: ["id", "text"],
                    additionalProperties: false,
                  },
                },
                texts: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { id: { type: "string" }, text: { type: "string" } },
                    required: ["id", "text"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["lines", "texts"],
              additionalProperties: false,
            },
          },
        },
        messages: [{ role: "user", content: buildTranslationPrompt(input) }],
      },
      { signal: input.signal },
    )
    .finalMessage()
    .catch((error: unknown) => {
      throw toProviderError(error);
    });
  input.onUsage?.({
    model: TRANSLATION_MODEL,
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
  });

  if (response.stop_reason === "refusal") throw new ProviderError("The model declined to translate this script");

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
  let parsed: { lines?: unknown };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProviderError("The translation could not be read");
  }
  const raw = parsed?.lines;
  if (!Array.isArray(raw)) throw new ProviderError("The translation could not be read");

  const kept = new ProviderError("The translation did not keep every line");
  if (raw.length !== input.lines.length) throw kept;
  const lines = raw.map((item, i) => {
    const entry = item as { id?: unknown; text?: unknown } | null;
    const source = input.lines[i]!;
    if (!entry || entry.id !== source.id || typeof entry.text !== "string") throw kept;
    return {
      id: source.id,
      text: trimToBudget(entry.text, lineBudget(source.seconds, input.language), input.language),
    };
  });

  const wanted = input.texts ?? [];
  const rawTexts = Array.isArray((parsed as { texts?: unknown }).texts) ? (parsed as { texts: unknown[] }).texts : [];
  const keptTexts = new ProviderError("The translation did not keep every text");
  if (rawTexts.length !== wanted.length) throw keptTexts;
  const texts = rawTexts.map((item, i) => {
    const entry = item as { id?: unknown; text?: unknown } | null;
    const source = wanted[i]!;
    if (!entry || entry.id !== source.id || typeof entry.text !== "string" || !entry.text.trim()) throw keptTexts;
    const text = entry.text.trim();
    return { id: source.id, text, runsLong: [...text].length > source.limit };
  });
  return { lines, texts };
}

export class AnthropicTranslationProvider {
  readonly name = "anthropic-translation";
  private readonly client: Anthropic;

  /** No model parameter. See `TRANSLATION_MODEL`. */
  constructor(apiKey: string) {
    if (!apiKey) throw new ProviderError("ANTHROPIC_API_KEY is not configured");
    this.client = new Anthropic({ apiKey });
  }

  translate(input: TranslateInput): Promise<{ lines: TranslatedLine[]; texts: TranslatedScreenText[] }> {
    return translateWith(this.client, input);
  }
}
