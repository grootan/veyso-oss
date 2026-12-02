import { prisma, Prisma, type Job } from "@veyso/database";

/** How many runs of a step keep their snapshot. Older runs keep their summary. */
export const SNAPSHOT_RETENTION = 10;

export interface StepResult<T> {
  /** Handed back to the caller, so wrapping a step does not change what it produces. */
  value: T;
  summary?: Record<string, unknown>;
  snapshot?: unknown;
  /** True when the step legitimately did nothing, e.g. a recording with no audio. */
  skipped?: boolean;
  /**
   * Set when the step failed but the pipeline is carrying on regardless.
   *
   * Some steps are deliberately never fatal — a failed visual description
   * costs the project its richest context, where failing the upload over it
   * would cost the project everything. Those failures still belong in the
   * history: recording them as `skipped` made a sixteen-second failure
   * indistinguishable from a no-op that was never attempted, and buried the
   * reason in a log instead of the row built to hold it.
   *
   * Steps that should stop the job throw instead; `runStep` rethrows those
   * unchanged so the worker's retry policy still sees them.
   */
  error?: string;
}

/**
 * Records one run of one step.
 *
 * Recording is advisory throughout. A project that produced a video but could
 * not write its own history is still a project with a video, so every database
 * call here is allowed to fail quietly — the same trade `recordUsage` and
 * `report` already make.
 *
 * The one thing that is not advisory is the error path: `runJob` inspects the
 * thrown error to decide whether the job is retryable, so the original is
 * rethrown untouched.
 */
export async function runStep<T>(job: Job, step: string, fn: () => Promise<StepResult<T>>): Promise<T> {
  const startedAt = new Date();
  const started = Date.now();

  const runId = await prisma.stepRun
    .create({
      data: { projectId: job.projectId, jobId: job.id, attempt: job.attemptCount, step, status: "running", startedAt },
      select: { id: true },
    })
    .then((run) => run.id)
    .catch((error: Error) => {
      console.warn(`[steps] could not open ${step}: ${error.message}`);
      return null;
    });

  try {
    const result = await fn();
    // Measured outside the recording path proper but inside this try only
    // because `fn` is: a snapshot the JSON column cannot hold must cost the step
    // its history, never its result, so `measure` swallows its own failure
    // rather than letting it reach the catch below and report a step that
    // succeeded as failed.
    const { snapshot, bytes } = measure(step, result.snapshot);

    if (runId) {
      await prisma.stepRun
        .update({
          where: { id: runId },
          data: {
            // A reported failure outranks `skipped`: a step that tried and
            // failed did not do nothing.
            status: result.error ? "failed" : result.skipped ? "skipped" : "completed",
            error: result.error ?? null,
            finishedAt: new Date(),
            durationMs: Date.now() - started,
            summary: (result.summary ?? {}) as object,
            snapshot: snapshot === null ? undefined : (snapshot as object),
            snapshotBytes: bytes,
          },
        })
        .catch((error: Error) => console.warn(`[steps] could not close ${step}: ${error.message}`));

      if (bytes !== null) await prune(job.projectId, step);
    }

    return result.value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (runId) {
      await prisma.stepRun
        .update({
          where: { id: runId },
          data: { status: "failed", finishedAt: new Date(), durationMs: Date.now() - started, error: message },
        })
        .catch((cause: Error) => console.warn(`[steps] could not fail ${step}: ${cause.message}`));
    }
    throw error;
  }
}

/**
 * The snapshot to store, and what it weighs.
 *
 * Steps hand back whatever their provider gave them — `script-generated` stores
 * a provider-shaped `edl` — so a value JSON cannot express is a live
 * possibility, and `JSON.stringify` throwing on a BigInt or a cycle is the
 * likeliest way it shows up. That is a recording failure like any other: the run
 * is stored without a snapshot and the step still reports what it did.
 */
function measure(step: string, value: unknown): { snapshot: unknown; bytes: number | null } {
  if (value === undefined) return { snapshot: null, bytes: null };
  try {
    const json = JSON.stringify(value);
    // `undefined` back from a successful stringify means the value has no JSON
    // form at all — a function, a bare symbol — which is a snapshot of nothing.
    if (json === undefined) return { snapshot: null, bytes: null };
    return { snapshot: value, bytes: Buffer.byteLength(json) };
  } catch (error) {
    console.warn(`[steps] could not serialise the ${step} snapshot: ${(error as Error).message}`);
    return { snapshot: null, bytes: null };
  }
}

/**
 * Drops the snapshot from all but the newest runs of a step.
 *
 * Runs on the write path rather than on a schedule: the worker has no cron, and
 * adding one to serve a housekeeping task would be new infrastructure for the
 * cheapest possible job.
 */
async function prune(projectId: string, step: string): Promise<void> {
  try {
    const keep = await prisma.stepRun.findMany({
      where: { projectId, step, NOT: { snapshotBytes: null } },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: SNAPSHOT_RETENTION,
      select: { id: true },
    });

    await prisma.stepRun.updateMany({
      where: { projectId, step, NOT: { snapshotBytes: null }, id: { notIn: keep.map((run) => run.id) } },
      // `undefined` tells Prisma to leave the column alone; an actual SQL NULL
      // needs the sentinel.
      data: { snapshot: Prisma.DbNull, snapshotBytes: null },
    });
  } catch (error) {
    console.warn(`[steps] could not prune ${step}: ${(error as Error).message}`);
  }
}
