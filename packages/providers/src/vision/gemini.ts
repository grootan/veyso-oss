import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import {
  ProviderError,
  videoAnalysisSchema,
  type AIProviderCapabilities,
  type VideoAnalysisInput,
  type VideoAnalysisProvider,
  type VideoAnalysisResult,
} from "@veyso/core";
import { captureAiGeneration } from "../ai-observability.js";

/**
 * Visual understanding, from frames rather than film.
 *
 * The obvious implementation uploads the recording and asks what happens in
 * it. This does not, and the reason is cost: a screen demo is minutes of
 * near-identical pixels, and paying a multimodal model to watch all of them
 * answers the same question as a dozen frames sampled where something changed.
 * The frames come from ffmpeg, which has already found the scene boundaries.
 *
 * What comes back is normalised immediately. Nothing outside this file sees
 * Gemini's own response shape, so replacing it is a matter of writing another
 * adapter rather than editing the pipeline.
 */
/**
 * The models to try, cheapest first, when nobody has chosen one.
 *
 * Aliases rather than pinned versions: this was `gemini-2.5-pro` until Google
 * retired it for new keys, and the failure was invisible — the model still
 * listed, still answered a GET with 200, and only `:generateContent` returned
 * 404. Aliases move with Google, so that retirement cannot recur.
 *
 * A chain rather than one model because no single one has been dependable:
 * within a single day `gemini-flash-latest` answered 503, and
 * `gemini-pro-latest` answered 200 and then 503 twice more. Flash first is a
 * deliberate trade — terser descriptions, in exchange for the cheapest call
 * that is actually answering.
 */
export const VISION_MODEL_CHAIN = ["gemini-flash-latest", "gemini-3.5-flash", "gemini-pro-latest"] as const;

const DEFAULT_MODEL = VISION_MODEL_CHAIN[VISION_MODEL_CHAIN.length - 1];
/**
 * Overridable so the adapter can be pointed at a Vertex-style proxy, a
 * corporate gateway, or a stub while testing. Defaults to Google's own.
 */
const ENDPOINT = () =>
  (process.env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "") + "/models";

/** Kept beside the prompt that depends on it. */
const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    scenes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          start: { type: "number" },
          end: { type: "number" },
          description: { type: "string" },
          actions: { type: "array", items: { type: "string" } },
          visualQuality: { type: "string", enum: ["good", "fair", "poor"] },
          relevance: { type: "number" },
        },
        required: ["start", "end", "description", "actions", "visualQuality", "relevance"],
      },
    },
  },
  required: ["scenes"],
} as const;

const SYSTEM_PROMPT = `You are looking at frames taken from a screen recording, in order, each labelled with the second it was captured.

Describe what the recording shows, as a list of scenes. For each scene give:
- start and end, in seconds, within the recording.
- description: what is on screen and what the person is doing.
- actions: the specific things they do, in plain words — "opens the projects menu", "types a date range". Not coordinates.
- visualQuality: "good", "fair" or "poor" — poor means blurred, mid-transition, or nothing legible.
- relevance: 0 to 1, how much this stretch matters to someone learning the product. A loading spinner is low; the step being demonstrated is high.

Scenes must not overlap and must stay inside the recording. Describe only what you can see. Do not invent steps between frames.`;

const mimeFor = (path: string): string => {
  const extension = extname(path).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".webp") return "image/webp";
  return "image/jpeg";
};

/**
 * Google's own explanation of a failure, when it is safe to repeat.
 *
 * Only `error.message` is taken, and only up to a sentence or two: the request
 * body carries base64 frames, and a provider that echoed the request back would
 * put them in a log. But discarding the message entirely cost more than it
 * saved — the answer to a day of hunting was sitting in it, saying the model
 * had been retired and naming its replacement.
 */
async function reason(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: unknown } };
    const message = body?.error?.message;
    if (typeof message !== "string" || message.trim() === "") return "";
    // Base64 is the shape a quoted frame would arrive in; never repeat it.
    if (/[A-Za-z0-9+/]{120,}/.test(message)) return "";
    return `: ${message.trim().slice(0, 300)}`;
  } catch {
    return "";
  }
}

export class GeminiVideoAnalysisProvider implements VideoAnalysisProvider {
  readonly name = "gemini";
  /**
   * Declared, not assumed. `video` is false deliberately: this adapter sends
   * frames, and claiming otherwise would let a caller hand it a file path and
   * be quietly disappointed.
   */
  readonly capabilities: AIProviderCapabilities = { text: true, image: true, video: false, audio: false };

  private readonly apiKey: string;
  /** What `testConnection` probes, and what a configured choice pins. */
  private readonly model: string;
  /**
   * The models to try in order. One entry when someone chose a model, because
   * an explicit choice is a choice — falling past it would bill them for a
   * model they did not pick.
   */
  private readonly chain: readonly string[];

  constructor(apiKey: string, model = process.env.GEMINI_MODEL) {
    if (!apiKey) throw new ProviderError("No Gemini key is configured");
    this.apiKey = apiKey;
    this.chain = model ? [model] : VISION_MODEL_CHAIN;
    this.model = model ?? DEFAULT_MODEL;
  }

  async analyzeVisuals(input: VideoAnalysisInput): Promise<VideoAnalysisResult> {
    if (input.keyframes.length === 0) {
      throw new ProviderError("There are no frames to analyse");
    }

    const parts: unknown[] = [{ text: SYSTEM_PROMPT }];
    parts.push({ text: `Recording length: ${input.durationSeconds.toFixed(2)} seconds.` });

    if (input.transcript?.length) {
      const lines = input.transcript
        .map((segment) => `[${segment.start.toFixed(2)} - ${segment.end.toFixed(2)}] ${segment.text.trim()}`)
        .join("\n");
      parts.push({ text: `What is said, for context:\n${lines}` });
    }

    for (const frame of input.keyframes) {
      parts.push({ text: `Frame at ${frame.timestamp.toFixed(2)}s:` });
      parts.push({
        inline_data: {
          mime_type: mimeFor(frame.imagePath),
          data: (await readFile(frame.imagePath)).toString("base64"),
        },
      });
    }

    const startedAt = Date.now();

    // Walked in order, cheapest first. A 503 means this model is busy, which is
    // a reason to ask a different one rather than to wait on this one — waiting
    // is right for a rate limit, where the request is the problem, and wrong
    // for a spike, where the model is.
    let response: Response | undefined;
    let model = this.model;
    let busy: ProviderError | undefined;

    for (const candidate of this.chain) {
      model = candidate;
      let attempt: Response;
      try {
        attempt = await fetch(`${ENDPOINT()}/${encodeURIComponent(candidate)}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: { responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA },
          }),
          signal: input.signal,
        });
      } catch (error) {
        throw new ProviderError(`Could not reach Gemini: ${(error as Error).message}`, true);
      }

      if (attempt.ok) {
        response = attempt;
        break;
      }

      const failure = new ProviderError(
        `Gemini request failed (${attempt.status})${await reason(attempt)}`,
        attempt.status >= 500,
      );

      // Only a busy model is worth asking someone else about. A rejected key or
      // a retired model fails identically everywhere, and walking the chain
      // would turn one clear error into three confusing ones.
      if (attempt.status !== 503) throw failure;
      busy = failure;
    }

    if (!response) throw busy ?? new ProviderError("Gemini returned no usable model", true);

    const body = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };

    // The tokens were always here. Reading only `candidates` is why the most
    // expensive call in the pipeline was recorded as costing nothing.
    const spent = body.usageMetadata;
    const usage =
      typeof spent?.promptTokenCount === "number"
        ? { inputTokens: spent.promptTokenCount, outputTokens: spent.candidatesTokenCount ?? 0 }
        : undefined;
    const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ProviderError("Gemini returned something that was not JSON");
    }

    const result = videoAnalysisSchema.safeParse({
      duration: input.durationSeconds,
      // The one that answered, not the one it started with: this feeds the
      // ledger and the step summary, and naming the first would attribute the
      // spend to a model that never ran.
      model,
      ...(typeof parsed === "object" && parsed !== null ? parsed : {}),
    });
    if (!result.success) {
      throw new ProviderError("Gemini returned an analysis that failed validation");
    }

    captureAiGeneration({
      provider: "gemini",
      model,
      input: [
        {
          role: "user",
          content: parts
            .filter((part): part is { text: string } => typeof (part as { text?: unknown }).text === "string")
            .map((part) => part.text)
            .join("\n"),
        },
      ],
      output: [{ role: "assistant", content: text }],
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      latencySeconds: (Date.now() - startedAt) / 1000,
    });

    // Clamped here rather than trusted: a scene past the end of the recording
    // would put a clip of nothing into whatever reads this next.
    return {
      ...result.data,
      usage,
      scenes: result.data.scenes
        .map((scene) => ({
          ...scene,
          start: Math.max(0, Math.min(scene.start, input.durationSeconds)),
          end: Math.max(0, Math.min(scene.end, input.durationSeconds)),
        }))
        .filter((scene) => scene.end > scene.start)
        .sort((a, b) => a.start - b.start),
    };
  }

  /**
   * Cheapest call that proves the key and the model both work.
   *
   * A POST to the model, not a GET on it. The GET was the bug: a retired model
   * still answers it with 200 and still lists `generateContent` among its
   * methods, so this reported "the model is available" while every analysis
   * 404'd.
   *
   * `countTokens` rather than `generateContent` because it discriminates just
   * as well — a model this key may not use answers 404 either way — while
   * costing nothing and returning in a fifth of a second. A real generation on
   * a thinking model overran the caller's timeout, which turned an honest test
   * into a different false answer.
   */
  async testConnection(signal?: AbortSignal): Promise<void> {
    const response = await fetch(`${ENDPOINT()}/${encodeURIComponent(this.model)}:countTokens`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "ok" }] }] }),
      signal,
    });

    // Gemini answers 400 for a malformed key rather than 401, so a bad request
    // to a body this simple means the credential, not the call.
    if ([400, 401, 403].includes(response.status)) throw new ProviderError("Gemini rejected that key.");
    if (response.status === 404) {
      throw new ProviderError(`Gemini will not serve "${this.model}"${await reason(response)}`);
    }
    if (!response.ok) throw new ProviderError(`Gemini replied ${response.status}${await reason(response)}`);
  }
}
