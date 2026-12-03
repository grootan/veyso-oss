import { createReadStream } from "node:fs";
import OpenAI, { toFile } from "openai";
import {
  ProviderError,
  limits,
  transcriptSchema,
  type Transcript,
  type TranscriptionInput,
  type TranscriptionProvider,
} from "@veyso/core";

interface WhisperWord {
  word: string;
  start: number;
  end: number;
}

interface WhisperSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number;
}

interface WhisperResponse {
  text: string;
  language?: string;
  segments?: WhisperSegment[];
  words?: WhisperWord[];
}

/** Whisper reports average log-probability; map it into a 0..1 confidence. */
function toConfidence(avgLogprob: number | undefined): number | undefined {
  if (avgLogprob === undefined || !Number.isFinite(avgLogprob)) return undefined;
  return Math.min(1, Math.max(0, Math.exp(avgLogprob)));
}

export class OpenAITranscriptionProvider implements TranscriptionProvider {
  readonly name = "openai-whisper";
  private readonly client: OpenAI;
  private readonly model: string;

  constructor(apiKey: string, model = process.env.OPENAI_TRANSCRIPTION_MODEL ?? "whisper-1") {
    if (!apiKey) throw new ProviderError("OPENAI_API_KEY is not configured");
    this.client = new OpenAI({ apiKey });
    this.model = model;
  }

  async transcribe(input: TranscriptionInput): Promise<Transcript> {
    let response: WhisperResponse;
    try {
      response = (await this.client.audio.transcriptions.create(
        {
          file: await toFile(createReadStream(input.audioPath), "audio.mp3"),
          model: this.model,
          language: input.language,
          response_format: "verbose_json",
          timestamp_granularities: ["segment", "word"],
        },
        { signal: input.signal },
      )) as unknown as WhisperResponse;
    } catch (error) {
      if (error instanceof OpenAI.APIError) {
        throw new ProviderError(
          `Transcription failed (${error.status ?? "network"})`,
          (error.status ?? 500) >= 500 || error.status === 429,
        );
      }
      throw new ProviderError("Transcription failed");
    }

    const words = response.words ?? [];
    const segments = (response.segments ?? []).map((segment) => ({
      start: segment.start,
      end: Math.max(segment.end, segment.start + 0.01),
      text: segment.text.trim(),
      confidence: toConfidence(segment.avg_logprob),
      // Whisper returns words for the whole file, so slot them into their segment.
      words: words
        .filter((word) => word.start >= segment.start && word.end <= segment.end + 0.001)
        .map((word) => ({ start: word.start, end: Math.max(word.end, word.start + 0.01), text: word.word.trim() }))
        .filter((word) => word.text.length > 0)
        .slice(0, 200),
    }));

    return transcriptSchema.parse({
      provider: this.name,
      language: response.language,
      text: response.text.slice(0, limits.maxTranscriptLength),
      segments: segments.filter((segment) => segment.text.length > 0),
    });
  }
}
