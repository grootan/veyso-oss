/** A progress report: true while the job is still wanted. */
type Report = (step: string, progress: number) => Promise<boolean>;

/**
 * How long a heartbeat keeps a job looking alive: forty-five minutes.
 *
 * A launch film normally finishes well inside it. One still running past it
 * is wedged — a hung render or a call that never answers — and beating for it
 * forever would keep refreshing `lockedAt`, so the API's stale check would
 * never settle its version: the customer could never ask again. Past the cap the heartbeat stops, the job
 * goes quiet, and the stale check is allowed to settle it.
 */
export const HEARTBEAT_MAX_MS = 45 * 60_000;

/**
 * Runs `work` with a report that remembers what it last said, and says it
 * again every `everyMs` until `work` settles — however it settles — or until
 * `maxMs` has passed, whichever comes first.
 */
export async function withHeartbeat<T>(
  report: Report,
  everyMs: number,
  work: (report: Report) => Promise<T>,
  maxMs: number = HEARTBEAT_MAX_MS,
): Promise<T> {
  let last = { step: "writing", progress: 0 };
  const tracked: Report = (step, progress) => {
    last = { step, progress };
    return report(step, progress);
  };
  const heartbeat = setInterval(() => {
    // Never awaited: a heartbeat that fails is only a missed heartbeat.
    void Promise.resolve()
      .then(() => report(last.step, last.progress))
      .catch(() => undefined);
  }, everyMs);
  heartbeat.unref?.();
  // Only the heartbeat stops at the cap; the work runs on, and its own
  // progress reports still land.
  const cap = setTimeout(() => clearInterval(heartbeat), maxMs);
  cap.unref?.();
  try {
    return await work(tracked);
  } finally {
    clearInterval(heartbeat);
    clearTimeout(cap);
  }
}
