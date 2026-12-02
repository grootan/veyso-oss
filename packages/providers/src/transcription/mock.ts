import { basename } from "node:path";
import { transcriptSchema, type Transcript, type TranscriptionInput, type TranscriptionProvider } from "@veyso/core";

const SENTENCES = [
  "First, open the project dashboard.",
  "Click the create project button in the top right.",
  "Give the project a name and pick a template.",
  "Upload the recording you want to work from.",
  "The pipeline transcribes the audio and writes a script.",
  "Review the script, then open the editor to fine tune it.",
];

/**
 * Produces a stable, plausible transcript without touching a network. Used in
 * tests and whenever no transcription key is configured, so the pipeline can be
 * exercised end to end offline.
 */
export class MockTranscriptionProvider implements TranscriptionProvider {
  readonly name = "mock";

  constructor(private readonly segmentSeconds = 4) {}

  async transcribe(input: TranscriptionInput): Promise<Transcript> {
    const label = basename(input.audioPath);
    const segments = SENTENCES.map((text, index) => ({
      start: index * this.segmentSeconds,
      end: (index + 1) * this.segmentSeconds,
      text,
      confidence: 0.9,
      words: text.split(" ").map((word, wordIndex, all) => ({
        start: index * this.segmentSeconds + (wordIndex / all.length) * this.segmentSeconds,
        end: index * this.segmentSeconds + ((wordIndex + 1) / all.length) * this.segmentSeconds,
        text: word,
      })),
    }));

    return transcriptSchema.parse({
      provider: this.name,
      language: "en",
      text: `${SENTENCES.join(" ")} (${label})`,
      segments,
    });
  }
}
