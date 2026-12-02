import { spokenText } from "./speech.js";
/**
 * Comparing what a step produced this time against last time.
 *
 * Every differ returns the same shape so the page renders any artifact through
 * one component. `key` identifies the entry within its run — an index, a
 * timestamp, a track role — and is only ever used for React keys and labels.
 */
export interface DiffEntry {
  key: string;
  label: string;
  before?: string;
  after?: string;
}

export type StepDiffKind = "segments" | "scenes" | "actions" | "timeline" | "cutPlan";

export interface StepDiff {
  kind: StepDiffKind;
  added: DiffEntry[];
  removed: DiffEntry[];
  changed: DiffEntry[];
  stats: Record<string, number>;
}

export const emptyDiff = (kind: StepDiffKind): StepDiff => ({
  kind,
  added: [],
  removed: [],
  changed: [],
  stats: {},
});

export function wordCount(text: string): number {
  // What will be said, so an inline pause marker is not counted as a word.
  const trimmed = spokenText(text);
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

export interface SceneSnapshot {
  index: number;
  script: string;
  sourceStart: number;
  sourceEnd: number;
}

/**
 * Scenes matched by index rather than by id.
 *
 * `saveScript` deletes the project's script and creates a fresh one on every
 * generation, which cascades to the `Scene` rows — so every rewrite regenerates
 * every scene id and an id-matched diff would report a total replacement each
 * time. Index survives, and the text is what the reader cares about.
 *
 * An insertion mid-script shifts every later index and reads as a run of
 * rewordings. That is a known limitation, not a bug to be surprised by.
 */
export function diffScenes(before: SceneSnapshot[], after: SceneSnapshot[]): StepDiff {
  const diff = emptyDiff("scenes");
  const byIndex = new Map(before.map((scene) => [scene.index, scene]));
  const seen = new Set<number>();

  for (const scene of after) {
    seen.add(scene.index);
    const previous = byIndex.get(scene.index);
    if (!previous) {
      diff.added.push({ key: String(scene.index), label: `Scene ${scene.index + 1}`, after: scene.script });
    } else if (previous.script !== scene.script) {
      diff.changed.push({
        key: String(scene.index),
        label: `Scene ${scene.index + 1}`,
        before: previous.script,
        after: scene.script,
      });
    }
  }

  for (const scene of before) {
    if (!seen.has(scene.index)) {
      diff.removed.push({ key: String(scene.index), label: `Scene ${scene.index + 1}`, before: scene.script });
    }
  }

  const wordsBefore = before.reduce((total, scene) => total + wordCount(scene.script), 0);
  const wordsAfter = after.reduce((total, scene) => total + wordCount(scene.script), 0);
  diff.stats = {
    scenesBefore: before.length,
    scenesAfter: after.length,
    reworded: diff.changed.length,
    wordsBefore,
    wordsAfter,
    wordDelta: wordsAfter - wordsBefore,
  };

  return diff;
}

export interface SegmentSnapshot {
  index: number;
  start: number;
  end: number;
  text: string;
}

/** Transcript segments are positional and stable, so index is the honest key. */
export function diffSegments(before: SegmentSnapshot[], after: SegmentSnapshot[]): StepDiff {
  const diff = emptyDiff("segments");
  const byIndex = new Map(before.map((segment) => [segment.index, segment]));
  const seen = new Set<number>();
  let retexted = 0;
  let retimed = 0;

  const timecode = (segment: SegmentSnapshot) => `${segment.start.toFixed(2)}–${segment.end.toFixed(2)}`;

  for (const segment of after) {
    seen.add(segment.index);
    const previous = byIndex.get(segment.index);
    if (!previous) {
      diff.added.push({ key: String(segment.index), label: timecode(segment), after: segment.text });
      continue;
    }
    const textChanged = previous.text !== segment.text;
    const timeChanged = previous.start !== segment.start || previous.end !== segment.end;
    if (!textChanged && !timeChanged) continue;
    if (textChanged) retexted += 1;
    if (timeChanged) retimed += 1;
    diff.changed.push({
      key: String(segment.index),
      label: timecode(segment),
      before: textChanged ? previous.text : timecode(previous),
      after: textChanged ? segment.text : timecode(segment),
    });
  }

  for (const segment of before) {
    if (!seen.has(segment.index)) {
      diff.removed.push({ key: String(segment.index), label: timecode(segment), before: segment.text });
    }
  }

  diff.stats = {
    segmentsBefore: before.length,
    segmentsAfter: after.length,
    retexted,
    retimed,
  };
  return diff;
}

export interface ActionSnapshot {
  timestamp: number;
  type: string;
  source: string;
  label?: string | null;
}

/** How far a re-detected action may move and still count as the same one. */
export const ACTION_MATCH_TOLERANCE_SECONDS = 0.25;

/**
 * The nearest unmatched candidate within tolerance, or -1.
 *
 * Nearest rather than first: the arrays come from database row order, which is
 * not sorted, and taking the first match in range pairs entries that merely
 * happen to be early — inventing a remove-and-add where a re-run only nudged
 * a boundary.
 */
function nearestWithin<T>(candidates: T[], distance: (candidate: T) => number, tolerance: number): number {
  let match = -1;
  let minDistance = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const d = distance(candidates[i]);
    if (d <= tolerance && d < minDistance) {
      match = i;
      minDistance = d;
    }
  }
  return match;
}

/**
 * Actions matched by timestamp proximity, and only where a re-run can change
 * them.
 *
 * `saveActions` deletes only `source: "vision"` rows before re-inserting —
 * `metadata` came from a recorder that knew what was actually clicked, and
 * `manual` is the user's own work. Neither is touched by a re-run, so counting
 * them as unchanged on every entry would bury the rows that did change.
 */
export function diffActions(before: ActionSnapshot[], after: ActionSnapshot[]): StepDiff {
  const diff = emptyDiff("actions");
  const isVision = (action: ActionSnapshot) => action.source === "vision";
  const visionBefore = before.filter(isVision);
  const visionAfter = after.filter(isVision);
  const preserved = after.filter((action) => !isVision(action)).length;

  const describe = (action: ActionSnapshot) =>
    `${action.type}${action.label ? ` "${action.label}"` : ""} at ${action.timestamp.toFixed(2)}s`;

  const unmatched = [...visionBefore];
  for (const action of visionAfter) {
    const match = nearestWithin(
      unmatched,
      (candidate) => (candidate.type === action.type ? Math.abs(candidate.timestamp - action.timestamp) : Infinity),
      ACTION_MATCH_TOLERANCE_SECONDS,
    );
    if (match === -1) {
      diff.added.push({ key: `a${action.timestamp}`, label: action.type, after: describe(action) });
      continue;
    }
    unmatched.splice(match, 1);
  }

  for (const action of unmatched) {
    diff.removed.push({ key: `b${action.timestamp}`, label: action.type, before: describe(action) });
  }

  diff.stats = {
    visionBefore: visionBefore.length,
    visionAfter: visionAfter.length,
    preserved,
    detected: diff.added.length,
    lost: diff.removed.length,
  };
  return diff;
}

export interface TimelineSnapshotStats {
  version: number;
  durationSeconds: number;
  /** Count of entries per audio track role. */
  tracks: Record<string, number>;
}

/** Timelines diff structurally: whole-JSON comparison would report every save as a rewrite. */
export function diffTimeline(before: TimelineSnapshotStats, after: TimelineSnapshotStats): StepDiff {
  const diff = emptyDiff("timeline");
  const roles = new Set([...Object.keys(before.tracks), ...Object.keys(after.tracks)]);

  for (const role of [...roles].sort()) {
    const had = before.tracks[role];
    const has = after.tracks[role];
    if (had === undefined) diff.added.push({ key: role, label: role, after: String(has) });
    else if (has === undefined) diff.removed.push({ key: role, label: role, before: String(had) });
    else if (had !== has) diff.changed.push({ key: role, label: role, before: String(had), after: String(has) });
  }

  diff.stats = {
    versionBefore: before.version,
    versionAfter: after.version,
    durationBefore: before.durationSeconds,
    durationAfter: after.durationSeconds,
    durationDelta: Number((after.durationSeconds - before.durationSeconds).toFixed(3)),
  };
  return diff;
}

export interface CutPlanSnapshot {
  keeps: { start: number; end: number }[];
  removedSeconds: number;
}

/** How far a kept range may move and still be the same take rather than a new one. */
const CUT_MATCH_TOLERANCE_SECONDS = 0.5;

export function diffCutPlan(before: CutPlanSnapshot, after: CutPlanSnapshot): StepDiff {
  const diff = emptyDiff("cutPlan");
  const range = (keep: { start: number; end: number }) => `${keep.start.toFixed(2)}–${keep.end.toFixed(2)}`;
  const unmatched = [...before.keeps];

  for (const keep of after.keeps) {
    const match = nearestWithin(
      unmatched,
      (candidate) => Math.abs(candidate.start - keep.start),
      CUT_MATCH_TOLERANCE_SECONDS,
    );
    if (match === -1) {
      diff.added.push({ key: `a${keep.start}`, label: "take", after: range(keep) });
      continue;
    }
    const [previous] = unmatched.splice(match, 1);
    if (previous.start !== keep.start || previous.end !== keep.end) {
      diff.changed.push({ key: `c${keep.start}`, label: "take", before: range(previous), after: range(keep) });
    }
  }

  for (const keep of unmatched) {
    diff.removed.push({ key: `b${keep.start}`, label: "take", before: range(keep) });
  }

  diff.stats = {
    takesBefore: before.keeps.length,
    takesAfter: after.keeps.length,
    removedSecondsBefore: before.removedSeconds,
    removedSecondsAfter: after.removedSeconds,
    removedSecondsDelta: Number((after.removedSeconds - before.removedSeconds).toFixed(3)),
  };
  return diff;
}

const isArray = (value: unknown): value is unknown[] => Array.isArray(value);
const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;

/**
 * Routes a step to its differ.
 *
 * Returns null rather than throwing when a snapshot is missing or its shape is
 * not what this build expects. Snapshots are JSON written by whatever version of
 * the worker was running at the time, and a shape change must degrade to "no
 * diff available" rather than take the history page down.
 */
export function diffStepSnapshots(step: string, before: unknown, after: unknown): StepDiff | null {
  if (before === null || before === undefined || after === null || after === undefined) return null;

  try {
    switch (step) {
      case "script-generated": {
        const a = field(before, "scenes");
        const b = field(after, "scenes");
        if (!isArray(a) || !isArray(b)) return null;
        return diffScenes(a as SceneSnapshot[], b as SceneSnapshot[]);
      }
      case "transcribed": {
        const a = field(before, "segments");
        const b = field(after, "segments");
        if (!isArray(a) || !isArray(b)) return null;
        return diffSegments(a as SegmentSnapshot[], b as SegmentSnapshot[]);
      }
      case "actions-detected": {
        const a = field(before, "actions");
        const b = field(after, "actions");
        if (!isArray(a) || !isArray(b)) return null;
        return diffActions(a as ActionSnapshot[], b as ActionSnapshot[]);
      }
      case "timeline-built":
        return diffTimeline(before as TimelineSnapshotStats, after as TimelineSnapshotStats);
      case "cut-planned":
        return diffCutPlan(before as CutPlanSnapshot, after as CutPlanSnapshot);
      default:
        return null;
    }
  } catch {
    return null;
  }
}
