import { randomUUID } from "node:crypto";
import { detectSceneChanges } from "@veyso/media";
import { actionSchema, limits, type Action, type VisionInput, type VisionProvider } from "@veyso/core";

/**
 * Action detection without a vision model.
 *
 * Screen recordings change abruptly when the user does something — a menu opens,
 * a page navigates, a dialog appears. ffmpeg's scene filter gives us those
 * moments cheaply and offline. We cannot tell *what* was clicked, so every
 * action is reported as `unknown` with no target rectangle; the editor lets the
 * user place the focus box. This keeps the core product independent of any
 * vision API, exactly as the architecture requires.
 */
export class HeuristicVisionProvider implements VisionProvider {
  readonly name = "heuristic";

  constructor(private readonly threshold = Number(process.env.VISION_SCENE_THRESHOLD ?? 0.28)) {}

  async analyzeVideo(input: VisionInput): Promise<Action[]> {
    const timestamps = await detectSceneChanges(input.videoPath, this.threshold);

    const actions: Action[] = [];
    let previous = -Infinity;
    for (const timestamp of timestamps) {
      // Collapse bursts: a single interaction often trips the filter several
      // times as the UI animates.
      if (timestamp - previous < 1.2) continue;
      if (timestamp >= input.durationSeconds) break;
      previous = timestamp;

      actions.push(
        actionSchema.parse({
          id: `action-${actions.length + 1}`,
          timestamp: Number(timestamp.toFixed(3)),
          type: "unknown",
          source: "vision",
          label: `Change at ${timestamp.toFixed(1)}s`,
          confidence: 0.4,
        }),
      );

      if (actions.length >= limits.maxActions) break;
    }

    return actions;
  }
}

/**
 * Mode A: the recorder already knows what the user did. Interaction metadata is
 * preferred over any inference, so these actions are marked `metadata` and the
 * planner trusts their targets.
 */
export function ingestActionMetadata(raw: unknown[]): Action[] {
  const actions: Action[] = [];
  for (const entry of raw.slice(0, limits.maxActions)) {
    const candidate = entry as Record<string, unknown>;
    const parsed = actionSchema.safeParse({
      ...candidate,
      id: typeof candidate.id === "string" && candidate.id.length > 0 ? candidate.id : randomUUID(),
      source: "metadata",
    });
    if (parsed.success) actions.push(parsed.data);
  }
  return actions.sort((a, b) => a.timestamp - b.timestamp);
}
