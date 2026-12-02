import { failDeadJobs } from "@veyso/database";
import { settleFailure } from "./failure.js";

/** How often a worker looks for jobs whose worker died. */
export const SWEEP_EVERY_MS = 60_000;

/**
 * Finds jobs whose worker died with no attempts left and settles each as a
 * failure.
 *
 * Without this a crash mid-job left the job `processing` for good: nothing
 * reclaims it, and a page only settles it when somebody opens the page.
 */
export async function sweepDeadJobs(): Promise<number> {
  const dead = await failDeadJobs();
  for (const job of dead) {
    console.warn(`[worker] ${job.type} job ${job.id} stopped with no attempts left; marked failed`);
    await settleFailure(job);
  }
  return dead.length;
}
