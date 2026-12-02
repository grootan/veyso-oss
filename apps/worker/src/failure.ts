import { prisma, type Job } from "@veyso/database";
import { failVersion } from "./versions.js";

/**
 * Whether a job's failure is the project's failure.
 *
 * Not for the preview-only jobs. A proxy is a smaller copy for the editor's
 * player and a thumbnail is a picture for the dashboard card; neither touches
 * the timeline, the script or the finished file, so losing one leaves the
 * project exactly as usable as it was. Marking it `failed` anyway is how a
 * launch video that had just finished came to read "Failed": the editor asked
 * for a proxy of a recording it does not have, and that job's failure took the
 * whole project with it.
 *
 * Nor for a language. A translation is made from a finished video and marks
 * its own row failed; the video in its own language is untouched by it.
 */
const SIDE_JOBS: readonly Job["type"][] = ["proxy", "thumbnail", "translate", "language_voice"];

export function failsTheProject(type: Job["type"]): boolean {
  return !SIDE_JOBS.includes(type);
}

/**
 * Whether a failure is the last word on a job. A failure that will be retried
 * is not news, and the retry may well succeed, so nothing is settled
 * until this is true.
 */
export function failedForGood(job: Pick<Job, "attemptCount" | "maxAttempts">, retryable: boolean): boolean {
  return !retryable || job.attemptCount >= job.maxAttempts;
}

/**
 * Settles what a job that failed for good leaves behind: the project, or for
 * a launch only the version it was making. Never throws. Shared by a job that
 * failed in hand and one whose worker died (`sweepDeadJobs`), so both leave
 * the same page behind.
 */
export async function settleFailure(job: Pick<Job, "id" | "type" | "projectId">): Promise<void> {
  if (!failsTheProject(job.type)) return;
  // A launch project may still have earlier versions to show, and those
  // keep it usable; only the version this job was making has failed.
  const settled =
    job.type === "launch"
      ? failVersion(job.id, job.projectId)
      : prisma.project.update({ where: { id: job.projectId }, data: { status: "failed" } });
  await settled.catch(() => undefined);
}
