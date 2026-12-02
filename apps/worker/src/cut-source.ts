import { readFrameJudgement, type CutSource, type Timeline } from "@veyso/core";
import { survivesCuts } from "@veyso/timeline";

// Moved to core so the API can answer a voice switch the same way; re-exported
// so the worker's imports keep reading from here.
export { readCutSourceSetting, type CutSource } from "@veyso/core";

/** Whether the recording's own audio is switched on. No timeline yet means a fresh narrated upload: off. */
export function originalVoiceOn(timeline: Timeline | undefined): boolean {
  return timeline?.audio.some((track) => track.role === "original" && track.enabled) ?? false;
}

export function chooseCutSource(input: { setting: CutSource; frameJudgement: unknown; voiceOn: boolean }): {
  source: CutSource;
  reason: string;
} {
  if (input.setting !== "frames") return { source: "transcript", reason: "CUT_SOURCE is transcript" };
  if (!readFrameJudgement(input.frameJudgement)) {
    return { source: "transcript", reason: "no frame scores for this project" };
  }
  if (input.voiceOn) return { source: "transcript", reason: "the original voice is on" };
  return { source: "frames", reason: "CUT_SOURCE is frames and the original voice is off" };
}

/** How sure the model must be before a second counts as dead. Anything but a probability means the default. */
export function frameThreshold(env: Record<string, string | undefined> = process.env): number | undefined {
  const raw = Number(env.CUT_DECISION_THRESHOLD);
  return env.CUT_DECISION_THRESHOLD?.trim() && Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : undefined;
}

/**
 * The transcript, split by the cut.
 *
 * Only a frame cut removes speech; a transcript cut is built around it. Lines
 * that do not survive a frame cut go to the script as background.
 */
export function splitByCut<T extends { start: number; end: number }>(
  segments: readonly T[],
  cutPlan: { keeps?: { start: number; end: number }[]; decidedBy?: string } | null | undefined,
): { kept: T[]; removed: T[] } {
  const keeps = cutPlan?.keeps ?? [];
  if (keeps.length === 0) return { kept: [...segments], removed: [] };
  const kept = segments.filter((segment) => survivesCuts(segment.start, segment.end, keeps));
  const removed =
    cutPlan?.decidedBy === "frames"
      ? segments.filter((segment) => !survivesCuts(segment.start, segment.end, keeps))
      : [];
  return { kept, removed };
}

/** The autocut job's payload, typed. Unknown fields and wrong types are dropped. */
export function readAutoCutPayload(payload: unknown): {
  enabled?: boolean;
  voiceOn?: boolean;
  realign: boolean;
  finalise?: boolean;
  refit?: boolean;
} {
  const raw = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const flag = (key: string) => (typeof raw[key] === "boolean" ? (raw[key] as boolean) : undefined);
  const result: ReturnType<typeof readAutoCutPayload> = { realign: flag("realign") ?? true };
  for (const key of ["enabled", "voiceOn", "finalise", "refit"] as const) {
    const value = flag(key);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/** A plan that keeps the whole recording: auto-cut is on, and this time there was nothing to take out. */
export interface NoCutPlan {
  keeps: { start: number; end: number }[];
  keptSeconds: number;
  removedSeconds: number;
  decidedBy: string;
  windows?: unknown[];
}

/**
 * What to write to `cutPlan`, with null meaning clear it.
 *
 * Under a second removed is not worth a cut, and the upload and the Auto-cut
 * button have always cleared the plan for it. A voice switch must not: a clear
 * plan is how the editor and the API know auto-cut is off, so clearing it there
 * turned auto-cut off behind the user's back and the frame cut was never put
 * back when the voice went off again. On a voice switch the plan keeps the
 * whole recording instead, and carries the narration windows so their pins
 * survive the round trip.
 */
export function cutPlanToStore<P extends { keeps: { start: number; end: number }[]; removedSeconds: number }>(
  plan: P | null,
  options: { voiceSwitch: boolean; durationSeconds: number; decidedBy: string; windows?: unknown[] },
): P | NoCutPlan | null {
  if (plan && plan.removedSeconds >= 1) return plan;
  // A keep with no length would play nothing, which is worse than no plan.
  if (!options.voiceSwitch || !(options.durationSeconds > 0)) return null;
  return {
    keeps: [{ start: 0, end: options.durationSeconds }],
    keptSeconds: options.durationSeconds,
    removedSeconds: 0,
    decidedBy: options.decidedBy,
    ...(options.windows && options.windows.length > 0 ? { windows: options.windows } : {}),
  };
}
