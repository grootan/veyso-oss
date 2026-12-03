import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "@veyso/database";
import { NotFoundError, diffStepSnapshots } from "@veyso/core";
import { projectId, requireProject } from "./projects.js";

/**
 * The recorded history of a project's pipeline.
 *
 * Read-only. Nothing here writes: runs are recorded by the worker as they
 * happen, and this is the window onto them.
 */
export async function registerStepRoutes(app: FastifyInstance): Promise<void> {
  const params = z.object({ id: z.string().uuid() });
  const runParams = params.extend({ runId: z.string().uuid() });

  /** Cost is attributed by time window: steps within a job never overlap, so a
   *  usage event belongs to whichever run was open when it was recorded. This
   *  stays correct when a job retries and runs the same step twice. */
  const costFor = (
    events: { jobId: string | null; costUsd: number; createdAt: Date }[],
    run: { jobId: string; startedAt: Date; finishedAt: Date | null },
  ) =>
    events
      .filter(
        (event) =>
          event.jobId === run.jobId &&
          event.createdAt >= run.startedAt &&
          event.createdAt <= (run.finishedAt ?? new Date()),
      )
      .reduce((total, event) => total + event.costUsd, 0);

  app.get("/api/projects/:id/steps", async (request) => {
    const id = projectId(request.params);
    // An unknown project has no history, but neither does a new one — without
    // this the two are indistinguishable, and a mistyped id reads as an empty
    // timeline instead of a 404.
    await requireProject(id);

    const [runs, events] = await Promise.all([
      prisma.stepRun.findMany({
        where: { projectId: id },
        orderBy: { startedAt: "desc" },
        select: {
          id: true,
          jobId: true,
          step: true,
          status: true,
          attempt: true,
          startedAt: true,
          finishedAt: true,
          durationMs: true,
          summary: true,
          snapshotBytes: true,
          error: true,
          job: { select: { type: true } },
        },
      }),
      prisma.usageEvent.findMany({
        where: { projectId: id },
        select: { jobId: true, costUsd: true, createdAt: true },
      }),
    ]);

    return {
      runs: runs.map(({ snapshotBytes, job, ...run }) => ({
        ...run,
        jobType: job.type,
        // Derived from the byte count so a listing never loads snapshot payloads
        // it is not going to show.
        hasSnapshot: snapshotBytes !== null,
        costUsd: costFor(events, run),
      })),
    };
  });

  app.get("/api/projects/:id/steps/:runId", async (request) => {
    const { id, runId } = runParams.parse(request.params);
    const run = await prisma.stepRun.findFirst({ where: { id: runId, projectId: id } });
    if (!run) throw new NotFoundError("Step run");
    // A pruned run has no output left to show. 404 rather than 200 with a null
    // body, so the page can say "aged out" instead of rendering an empty panel
    // that reads as "this step produced nothing".
    if (run.snapshotBytes === null) throw new NotFoundError("Step output");
    return run;
  });

  app.get("/api/projects/:id/steps/:runId/diff", async (request) => {
    const { id, runId } = runParams.parse(request.params);

    const run = await prisma.stepRun.findFirst({ where: { id: runId, projectId: id } });
    if (!run) throw new NotFoundError("Step run");

    const previous = await prisma.stepRun.findFirst({
      where: { projectId: id, step: run.step, status: "completed", startedAt: { lt: run.startedAt } },
      orderBy: { startedAt: "desc" },
    });
    if (!previous) throw new NotFoundError("Previous run");

    const diff = diffStepSnapshots(run.step, previous.snapshot, run.snapshot);
    // Either snapshot may have been pruned, and an older one may predate a
    // shape change. Both are "no diff available", not an error worth a 500.
    if (!diff) throw new NotFoundError("Diff");
    return diff;
  });
}
