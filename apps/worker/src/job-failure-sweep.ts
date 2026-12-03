import { sweepOldJobFailures } from "@veyso/database";

/**
 * Deletes job failure records past keeping, once a day.
 *
 * On the worker because it already has a clock and the API should not do
 * housekeeping on somebody's request. Once a day is plenty: the promise is
 * "kept 90 days", and a day late is still 90 days.
 */
export const JOB_FAILURE_SWEEP_EVERY_MS = 24 * 3600_000;

let lastAt = 0;
let running = false;

/** Runs the sweep when a day has passed. Whether it ran. Never throws. */
export async function maybeSweepJobFailures(
  now = Date.now(),
  sweep: (now: Date) => Promise<number> = sweepOldJobFailures,
): Promise<boolean> {
  if (running || (lastAt && now - lastAt < JOB_FAILURE_SWEEP_EVERY_MS)) return false;
  running = true;
  lastAt = now;
  try {
    const removed = await sweep(new Date(now));
    if (removed > 0) console.info(`[worker] removed ${removed} job failures older than 90 days`);
  } catch (error) {
    console.error("[worker] job failure sweep failed", error);
  } finally {
    running = false;
  }
  return true;
}

/** For tests. */
export function forgetJobFailureSweep(): void {
  lastAt = 0;
  running = false;
}
