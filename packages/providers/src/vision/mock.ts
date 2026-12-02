import { actionSchema, type Action, type VisionInput, type VisionProvider } from "@veyso/core";

/** Evenly spaced clicks with plausible targets, for tests and offline runs. */
export class MockVisionProvider implements VisionProvider {
  readonly name = "mock";

  async analyzeVideo(input: VisionInput): Promise<Action[]> {
    const count = Math.max(1, Math.min(6, Math.floor(input.durationSeconds / 8)));
    const spacing = input.durationSeconds / (count + 1);

    return Array.from({ length: count }, (_, index) =>
      actionSchema.parse({
        id: `action-${index + 1}`,
        timestamp: Number((spacing * (index + 1)).toFixed(3)),
        type: index % 2 === 0 ? "click" : "typing",
        source: "vision",
        target: {
          x: 0.3 + (index % 3) * 0.12,
          y: 0.32 + (index % 2) * 0.2,
          width: 0.16,
          height: 0.07,
        },
        label: index % 2 === 0 ? `Click target ${index + 1}` : `Type into field ${index + 1}`,
        confidence: 0.75,
      }),
    );
  }
}
