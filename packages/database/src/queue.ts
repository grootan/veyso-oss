import { Prisma, type Job, type JobStatus, type JobType } from "@prisma/client";
import { prisma } from "./client.js";
import { STALE_AFTER_MINUTES } from "./stale.js";

/**
 * A database-backed work queue.
 *
 * Postgres is already a hard dependency and a single worker is the documented
 * default, so a table plus `FOR UPDATE SKIP LOCKED` buys correct multi-worker
 * behaviour without adding Redis. The interface is deliberately narrow so a
 * BullMQ implementation can replace it later without touching the pipeline.
 */
export interface JobQueue {
  enqueue(input: EnqueueInput): Promise<Job>;
  claim(): Promise<Job | null>;
  /** `note` records a non-fatal problem worth showing the user. */
  complete(jobId: string, note?: string | null): Promise<void>;
  /** `code` is the `AppError.code`, when the failure had one — it decides
   *  whether the project screen shows a button or only a message. */
  fail(jobId: string, error: string, retryable: boolean, code?: string | null): Promise<void>;
  /** Records progress; false once the job has been cancelled. */
  progress(jobId: string, step: string, progress: number): Promise<boolean>;
  /** Asks a queued or running job to stop. False if it had already finished. */
  cancel(jobId: string): Promise<boolean>;
  /** Calls `listener` after each job is written; the returned function stops it.
   *  A listener that throws is logged, never felt by whoever added the job. */
  onEnqueued(listener: () => void): () => void;
  /** Tells the listeners about jobs written some other way — `tx.job.create`
   *  inside a transaction — once that transaction has committed. */
  announce(): void;
}

export interface EnqueueInput {
  projectId: string;
  type: JobType;
  payload?: Prisma.InputJsonValue;
  maxAttempts?: number;
}

/** What `jobCannotFinish` reads of a job. */
export type JobLiveness = Pick<Job, "status" | "attemptCount" | "maxAttempts" | "lockedAt" | "updatedAt">;

/**
 * Whether a job can no longer finish the work waiting on it.
 *
 * Terminal is the plain case. The other is a job whose worker died mid-run
 * with no attempts left: it stays `processing`, and `claim` will never take it
 * again, because it only reclaims a quiet job that still has attempts. Gone
 * quiet past the stale window with none left is the same dead end as failed.
 * A missing job cannot finish anything either.
 *
 * One rule for everything that waits on a job — a version being made, a
 * language being made — so what the page settles as failed is decided in one
 * place.
 */
export function jobCannotFinish(job: JobLiveness | null | undefined, now = Date.now()): boolean {
  if (!job) return true;
  if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") return true;
  if (job.status !== "processing" || job.attemptCount < job.maxAttempts) return false;
  const lastHeard = (job.lockedAt ?? job.updatedAt).getTime();
  return now - lastHeard > STALE_AFTER_MINUTES * 60_000;
}

/**
 * Cancels a job only if it still cannot finish when the cancel lands, and
 * answers whether it did.
 *
 * `jobCannotFinish` reads a snapshot. A worker that reports in after that
 * read has refreshed `lockedAt` and is alive; cancelling it anyway would let
 * it charge for work the caller is about to mark failed (a worker asks the
 * job is still wanted before it charges, and that answer came back yes).
 * Checked and cancelled in one write, so a report and this cancel cannot
 * both win: whichever lands first decides. The columns hold UTC without a
 * zone (Prisma writes them so), hence the clock read in UTC, whatever zone
 * the database runs in.
 */
export async function cancelDeadJob(jobId: string): Promise<boolean> {
  const count = await prisma.$executeRaw`
    UPDATE "Job"
    SET status = 'cancelled'::"JobStatus", "completedAt" = NOW(), "updatedAt" = NOW(),
        "errorCode" = ${WORKER_STOPPED}
    WHERE id = ${jobId}
      AND status = 'processing'::"JobStatus"
      AND "attemptCount" >= "maxAttempts"
      AND COALESCE("lockedAt", "updatedAt") < (NOW() AT TIME ZONE 'UTC') - (${STALE_AFTER_MINUTES} || ' minutes')::interval
  `;
  return count > 0;
}

/**
 * The `errorCode` of a job whose worker died with no attempts left, whether
 * the worker's sweep (`failDeadJobs`) or a page settling it (`cancelDeadJob`)
 * got there first. It is how the sweep finds the ones a page settled, to tell
 * their owner.
 */
export const WORKER_STOPPED = "worker_stopped";

const WORKER_STOPPED_MESSAGE = "This stopped partway through and could not be finished.";

/**
 * Fails every job whose worker died with no attempts left, and returns them.
 *
 * Nothing else would: `claim` only reclaims a quiet job with attempts left,
 * and a page settles a dead job only when somebody opens it — which, for the
 * person who closed the tab and is waiting on an email, is never. The same
 * rule as `jobCannotFinish`, in one write, so two workers sweeping at once
 * each get different rows and every dead job is returned exactly once.
 * `projectIds` narrows it, for tests sharing a database.
 */
export async function failDeadJobs(options: { projectIds?: string[] } = {}): Promise<Job[]> {
  const only =
    options.projectIds && options.projectIds.length > 0
      ? Prisma.sql`AND "projectId" IN (${Prisma.join(options.projectIds)})`
      : Prisma.empty;
  return prisma.$queryRaw<Job[]>`
    UPDATE "Job"
    SET status = 'failed'::"JobStatus",
        error = ${WORKER_STOPPED_MESSAGE},
        "errorCode" = ${WORKER_STOPPED},
        "failedAt" = NOW(), "updatedAt" = NOW(), "lockedAt" = NULL
    WHERE status = 'processing'::"JobStatus"
      AND "attemptCount" >= "maxAttempts"
      AND COALESCE("lockedAt", "updatedAt") < (NOW() AT TIME ZONE 'UTC') - (${STALE_AFTER_MINUTES} || ' minutes')::interval
      ${only}
    RETURNING *
  `;
}

export class PostgresJobQueue implements JobQueue {
  private readonly listeners = new Set<() => void>();

  onEnqueued(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async enqueue(input: EnqueueInput): Promise<Job> {
    const job = await prisma.job.create({
      data: {
        projectId: input.projectId,
        type: input.type,
        payload: input.payload ?? {},
        maxAttempts: input.maxAttempts ?? Number(process.env.JOB_MAX_ATTEMPTS ?? 3),
      },
    });
    this.announce();
    return job;
  }

  announce(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("[queue] enqueue listener failed", error);
      }
    }
  }

  /**
   * Atomically takes the oldest available job. `SKIP LOCKED` means two workers
   * racing for the same row simply pick different rows instead of blocking, and
   * the `lockedAt` clause reclaims jobs whose worker died mid-run.
   */
  async claim(): Promise<Job | null> {
    const rows = await prisma.$queryRaw<Job[]>`
      UPDATE "Job"
      SET status = 'processing'::"JobStatus",
          "attemptCount" = "attemptCount" + 1,
          "startedAt" = COALESCE("startedAt", NOW()),
          "lockedAt" = NOW(),
          "updatedAt" = NOW()
      WHERE id = (
        SELECT id FROM "Job"
        WHERE status = 'queued'::"JobStatus"
           OR (status = 'processing'::"JobStatus"
               AND "lockedAt" < NOW() - (${STALE_AFTER_MINUTES} || ' minutes')::interval
               AND "attemptCount" < "maxAttempts")
        ORDER BY "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING *;
    `;
    return rows[0] ?? null;
  }

  /**
   * Records progress, and answers whether the job is still wanted.
   *
   * The answer comes back from the same write that records the progress: a
   * render reports on every frame, so this is already the most frequent thing
   * it does, and asking the question separately would double the traffic to say
   * "no" a few thousand times. `updateMany` rather than `update` because a job
   * that has been cancelled must not be resurrected into `processing` by its
   * own progress report — matching on the status is what makes the write a
   * no-op once somebody has cancelled it.
   */
  async progress(jobId: string, step: string, progress: number): Promise<boolean> {
    const { count } = await prisma.job.updateMany({
      where: { id: jobId, status: { in: ["queued", "processing"] } },
      data: { step, progress: Math.min(1, Math.max(0, progress)), lockedAt: new Date() },
    });
    return count > 0;
  }

  /**
   * Asks for a job to stop.
   *
   * Only marks the row. What actually stops depends on the work: a render
   * notices on its next frame and tears down its browser, anything else
   * finishes the step it is on and stops before the next. Nothing is killed
   * mid-write.
   */
  async cancel(jobId: string): Promise<boolean> {
    const { count } = await prisma.job.updateMany({
      where: { id: jobId, status: { in: ["queued", "processing"] } },
      data: { status: "cancelled", completedAt: new Date() },
    });
    return count > 0;
  }

  async complete(jobId: string, note?: string | null): Promise<void> {
    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: "completed",
        progress: 1,
        completedAt: new Date(),
        lockedAt: null,
        // Cleared by default so a retry does not keep showing the previous
        // attempt's failure, but a note from a step that degraded rather than
        // failed is kept — the user still needs to see it.
        error: note ?? null,
      },
    });
  }

  /**
   * Only recoverable failures go back on the queue. A malformed upload or an
   * invalid timeline will fail identically on every attempt, so retrying it just
   * burns provider quota and delays the error the user needs to see.
   */
  async fail(jobId: string, error: string, retryable: boolean, code?: string | null): Promise<void> {
    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) return;

    const canRetry = retryable && job.attemptCount < job.maxAttempts;
    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: canRetry ? "queued" : "failed",
        error: error.slice(0, 2000),
        errorCode: code ?? null,
        failedAt: canRetry ? null : new Date(),
        lockedAt: null,
      },
    });
  }
}

export const jobQueue: JobQueue = new PostgresJobQueue();

export type { Job, JobStatus, JobType };
