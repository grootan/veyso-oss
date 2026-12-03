import { Prisma } from "@prisma/client";
import { prisma } from "./client.js";
import { STALE_AFTER_MINUTES } from "./stale.js";

export interface PendingWork {
  /** Jobs a worker's `claim` would take: queued, or gone quiet with attempts left. */
  claimable: number;
  /** Jobs a live worker is on now. Their machine is busy, not free for the next one. */
  running: number;
  /** A job gone quiet with no attempts left, which only a worker's sweep settles. */
  deadJobs: boolean;
}

/**
 * What a worker would find to do if one were awake.
 *
 * The API asks this before it starts a worker machine. Each condition is the
 * one the worker itself uses — `claim` and `failDeadJobs` — so
 * the API never starts a machine for work the worker would not take, nor
 * leaves asleep a worker that would find some.
 *
 * The clock is read in UTC throughout, as `failDeadJobs` reads it: the columns
 * hold UTC without a zone, and a bare `NOW()` on a database in another zone
 * would count a job that is running as abandoned. On a UTC database, which
 * production is, the answers are the same as `claim`'s.
 *
 * `projectIds` narrows the jobs to those projects for tests sharing a database.
 */
export async function pendingWork(options: { projectIds?: string[] } = {}): Promise<PendingWork> {
  const only =
    options.projectIds === undefined
      ? Prisma.empty
      : options.projectIds.length > 0
        ? Prisma.sql`AND "projectId" IN (${Prisma.join(options.projectIds)})`
        : Prisma.sql`AND FALSE`;

  const [jobs] = await prisma.$queryRaw<Array<{ claimable: number; running: number; dead: number }>>`
    SELECT
      COUNT(*) FILTER (
        WHERE status = 'queued'::"JobStatus"
           OR (status = 'processing'::"JobStatus"
               AND "lockedAt" < (NOW() AT TIME ZONE 'UTC') - (${STALE_AFTER_MINUTES} || ' minutes')::interval
               AND "attemptCount" < "maxAttempts")
      )::int AS claimable,
      COUNT(*) FILTER (
        WHERE status = 'processing'::"JobStatus"
          AND COALESCE("lockedAt", "updatedAt") >= (NOW() AT TIME ZONE 'UTC') - (${STALE_AFTER_MINUTES} || ' minutes')::interval
      )::int AS running,
      COUNT(*) FILTER (
        WHERE status = 'processing'::"JobStatus"
          AND "attemptCount" >= "maxAttempts"
          AND COALESCE("lockedAt", "updatedAt") < (NOW() AT TIME ZONE 'UTC') - (${STALE_AFTER_MINUTES} || ' minutes')::interval
      )::int AS dead
    FROM "Job"
    WHERE status IN ('queued'::"JobStatus", 'processing'::"JobStatus") ${only}
  `;

  return { claimable: jobs?.claimable ?? 0, running: jobs?.running ?? 0, deadJobs: (jobs?.dead ?? 0) > 0 };
}
