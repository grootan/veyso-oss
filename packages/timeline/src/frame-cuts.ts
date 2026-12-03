import type { FrameScore } from "@veyso/core";
import { defaultCutOptions, type CutPlan, type TimeRange } from "./cuts.js";

/**
 * Cuts from what the screen shows, rather than from when someone stopped talking.
 *
 * The scores come from the `frames-judged` step: for every second, how sure
 * the model is that the screen is waiting on something, and that nothing on it
 * is changing. Waiting is cut whether or not someone talks over it — that is
 * the waste transcript cuts can never reach. A still screen is only cut when
 * nobody is talking, because talking over a still screen usually means it is
 * being explained.
 */

export interface FrameCutInput {
  durationSeconds: number;
  scores: readonly FrameScore[];
  /** When someone is talking. Suppresses the still rule, never the waiting one. */
  speech?: readonly TimeRange[];
  /** Click and typing times from the recorder. The moments around them are never cut. */
  actions?: readonly number[];
  /** Ranges the user pinned. Never cut. */
  pinned?: readonly TimeRange[];
  threshold?: number;
}

export interface FrameStretch extends TimeRange {
  duration: number;
  /** Whichever answer was stronger across the stretch. Shown to the user as the reason. */
  reason: "waiting" | "still";
  confidence: number;
}

const DEFAULT_THRESHOLD = 0.5;
/** Shorter than this once trimmed, and a stretch is left alone: cutting it looks twitchy. */
const MIN_STRETCH_SECONDS = 2;
/** Same floor as transcript cuts: a plan leaving less than this is not a plan. */
const MIN_SURVIVING_SECONDS = 3;

const overlaps = (a: TimeRange, b: TimeRange) => a.start < b.end && a.end > b.start;

export function findDeadStretches(input: FrameCutInput): FrameStretch[] {
  // Use the given threshold only when it is in (0, 1], else default to 0.5
  const threshold =
    input.threshold !== undefined && input.threshold > 0 && input.threshold <= 1 ? input.threshold : DEFAULT_THRESHOLD;
  const { handleSeconds, afterActionSeconds } = defaultCutOptions;
  const protectedRanges: TimeRange[] = [
    ...(input.actions ?? []).map((at) => ({ start: at - handleSeconds, end: at + afterActionSeconds })),
    ...(input.pinned ?? []),
  ];

  const dead = (score: FrameScore): "waiting" | "still" | null => {
    const second = { start: score.at - 0.5, end: score.at + 0.5 };
    if (protectedRanges.some((range) => overlaps(range, second))) return null;
    if ((score.waiting ?? 0) >= threshold) return "waiting";
    const talking = (input.speech ?? []).some((range) => overlaps(range, { start: score.at - 1, end: score.at + 1 }));
    if ((score.still ?? 0) >= threshold && !talking) return "still";
    return null;
  };

  const stretches: FrameStretch[] = [];
  let run: FrameScore[] = [];

  const close = () => {
    if (run.length === 0) return;
    const start = Math.max(0, run[0].at - 0.5) + handleSeconds;
    const end = Math.min(input.durationSeconds, run[run.length - 1].at + 0.5) - handleSeconds;
    if (end - start >= MIN_STRETCH_SECONDS) {
      const mean = (pick: (score: FrameScore) => number | null) =>
        run.reduce((total, score) => total + (pick(score) ?? 0), 0) / run.length;
      const waiting = mean((score) => score.waiting);
      const still = mean((score) => score.still);
      stretches.push({
        start: Number(start.toFixed(3)),
        end: Number(end.toFixed(3)),
        duration: Number((end - start).toFixed(3)),
        reason: waiting >= still ? "waiting" : "still",
        confidence: Number(Math.max(waiting, still).toFixed(3)),
      });
    }
    run = [];
  };

  for (const score of [...input.scores].sort((a, b) => a.at - b.at)) {
    if (dead(score)) run.push(score);
    else close();
  }
  close();
  return stretches;
}

/** The keeps with the stretches taken out of them. */
export function removeStretches(keeps: readonly TimeRange[], stretches: readonly TimeRange[]): TimeRange[] {
  let result = keeps.map((keep) => ({ ...keep }));
  for (const stretch of stretches) {
    result = result.flatMap((keep) => {
      if (!overlaps(keep, stretch)) return [keep];
      const pieces: TimeRange[] = [];
      if (stretch.start > keep.start) pieces.push({ start: keep.start, end: stretch.start });
      if (stretch.end < keep.end) pieces.push({ start: stretch.end, end: keep.end });
      return pieces;
    });
  }
  return result;
}

export function planFrameCuts(input: FrameCutInput): CutPlan & { stretches: FrameStretch[] } {
  const duration = Math.max(0, input.durationSeconds);
  const whole = { keeps: [{ start: 0, end: duration }], keptSeconds: duration, removedSeconds: 0, stretches: [] };
  if (duration <= 0) return { ...whole, keeps: [] };

  const stretches = findDeadStretches(input);
  const keeps = removeStretches([{ start: 0, end: duration }], stretches).filter(
    (keep) => keep.end - keep.start >= defaultCutOptions.minKeepSeconds,
  );
  const keptSeconds = keeps.reduce((total, keep) => total + (keep.end - keep.start), 0);
  if (keeps.length === 0 || keptSeconds < MIN_SURVIVING_SECONDS) return whole;

  return {
    keeps: keeps.map((keep) => ({ start: Number(keep.start.toFixed(3)), end: Number(keep.end.toFixed(3)) })),
    keptSeconds: Number(keptSeconds.toFixed(3)),
    removedSeconds: Number((duration - keptSeconds).toFixed(3)),
    stretches,
  };
}

/**
 * Narration windows that do not play over a removed stretch.
 *
 * If every window overlaps one, all of them are returned: a scene with no
 * window at all is worse than a line that starts over the end of a wait, and
 * the final keeps have the stretches taken out regardless.
 */
export function outsideStretches<T extends TimeRange>(candidates: readonly T[], stretches: readonly TimeRange[]): T[] {
  const clear = candidates.filter((candidate) => !stretches.some((stretch) => overlaps(candidate, stretch)));
  return clear.length > 0 ? clear : [...candidates];
}

/**
 * Keeps with frame stretches taken out, less any sliver too short to play.
 *
 * With no stretches the keeps come back untouched: a plan that frames never
 * cut is not re-filtered here.
 */
export function keepsAfterFrameCuts(keeps: readonly TimeRange[], stretches: readonly TimeRange[]): TimeRange[] {
  if (stretches.length === 0) return keeps.map((keep) => ({ ...keep }));
  return removeStretches(keeps, stretches).filter((keep) => keep.end - keep.start >= defaultCutOptions.minKeepSeconds);
}

/** Ranges that meet or overlap, as one. */
function mergeTouching(ranges: readonly TimeRange[]): TimeRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: TimeRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 0.001) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/**
 * The keeps for a set of narration windows, after the frame cuts.
 *
 * A pinned window is kept whole even where it covers a removed wait: a pin
 * means "this footage stays", whichever method cut around it. Every other
 * window loses the stretches, and any sliver too short to play. Can come back
 * empty, which the caller must refuse rather than store.
 */
export function keepsForWindows(
  windows: readonly (TimeRange & { pinned?: boolean | null })[],
  stretches: readonly TimeRange[],
): TimeRange[] {
  const pinned = windows.filter((window) => window.pinned).map(({ start, end }) => ({ start, end }));
  const free = windows.filter((window) => !window.pinned).map(({ start, end }) => ({ start, end }));
  return mergeTouching([...keepsAfterFrameCuts(mergeTouching(free), stretches), ...pinned]);
}
