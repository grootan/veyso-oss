import { generatedScriptSchema, type GeneratedScript, type ScriptInput, type ScriptProvider } from "@veyso/core";

/**
 * Deterministic stand-in used by tests, CI and any deployment without an LLM key.
 * It groups transcript segments into scenes and lightly cleans the text, which is
 * enough to exercise the whole pipeline without a network call.
 */
export class MockScriptProvider implements ScriptProvider {
  readonly name = "mock";

  async generateScript(input: ScriptInput): Promise<GeneratedScript> {
    const segments = input.transcript.segments;
    if (segments.length === 0) {
      return generatedScriptSchema.parse({
        scenes: [{ id: "scene-1", script: `A walkthrough of ${input.projectName}.`, sourceStart: 0, sourceEnd: 1 }],
      });
    }

    const target = Math.min(input.maxScenes ?? 8, Math.max(1, Math.ceil(segments.length / 3)));
    const perScene = Math.ceil(segments.length / target);
    const scenes = [];

    for (let index = 0; index < target; index += 1) {
      const slice = segments.slice(index * perScene, (index + 1) * perScene);
      if (slice.length === 0) break;
      const text = slice
        .map((segment) => segment.text.trim())
        .join(" ")
        .replace(/\s+/g, " ")
        .replace(/\b(um|uh|erm|you know)\b[,\s]*/gi, "")
        .trim();
      scenes.push({
        id: `scene-${index + 1}`,
        script: text.length > 0 ? text : `Step ${index + 1}.`,
        sourceStart: slice[0].start,
        sourceEnd: slice[slice.length - 1].end,
      });
    }

    return generatedScriptSchema.parse({ scenes });
  }
}
