import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobQueue, prisma } from "@veyso/database";

/**
 * Stopping a render, through the queue rather than through Remotion.
 *
 * The mechanism is small and easy to get subtly wrong: the worker learns it has
 * been cancelled from the *reply to its own progress write*, so that write has
 * to both refuse to resurrect a cancelled job and report the refusal. Getting
 * either half wrong gives a render that either cannot be stopped or stops
 * itself, and neither shows up until there is an hour of encoding to throw
 * away.
 */
const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("cancelling a job", () => {
  let projectId: string;
  const created: string[] = [];

  beforeAll(async () => {
    const project = await prisma.project.create({ data: { name: "cancel test" } });
    projectId = project.id;
  });

  afterAll(async () => {
    for (const id of created) await prisma.job.deleteMany({ where: { id } }).catch(() => undefined);
    await prisma.project.deleteMany({ where: { id: projectId } }).catch(() => undefined);
  });

  const newJob = async () => {
    const job = await jobQueue.enqueue({ projectId, type: "render" });
    created.push(job.id);
    return job;
  };

  it("reports the job as still wanted while it is running", async () => {
    const job = await newJob();
    expect(await jobQueue.progress(job.id, "rendering", 0.1)).toBe(true);
  });

  it("tells the next progress report that the job has been cancelled", async () => {
    const job = await newJob();
    expect(await jobQueue.progress(job.id, "rendering", 0.1)).toBe(true);

    expect(await jobQueue.cancel(job.id)).toBe(true);

    // This is the signal the render acts on. If it came back true, a render
    // would run to completion after being cancelled.
    expect(await jobQueue.progress(job.id, "rendering", 0.2)).toBe(false);
  });

  it("does not let a late progress write revive a cancelled job", async () => {
    const job = await newJob();
    await jobQueue.cancel(job.id);
    await jobQueue.progress(job.id, "rendering", 0.9);

    const row = await prisma.job.findUnique({ where: { id: job.id } });
    expect(row?.status).toBe("cancelled");
    // The frame it was on when it stopped, not the one it never reached.
    expect(row?.progress).not.toBe(0.9);
  });

  it("releases a project whose render was orphaned", async () => {
    // The case the worker cannot cover. A render whose machine was replaced
    // leaves a `processing` row with nobody behind it; cancelling has to put
    // the project down itself, or it reads "Rendering" for ever because the
    // code that clears it lives in a worker that no longer exists.
    const job = await newJob();
    await prisma.project.update({ where: { id: projectId }, data: { status: "rendering" } });

    await jobQueue.cancel(job.id);
    // What the route does after cancelling, and the reason it is conditional:
    // it must not overwrite a status that arrived in between.
    await prisma.project.updateMany({ where: { id: projectId, status: "rendering" }, data: { status: "ready" } });

    const after = await prisma.project.findUnique({ where: { id: projectId } });
    expect(after?.status).toBe("ready");
  });

  it("does not drag a finished project back to ready", async () => {
    await prisma.project.update({ where: { id: projectId }, data: { status: "completed" } });
    await prisma.project.updateMany({ where: { id: projectId, status: "rendering" }, data: { status: "ready" } });

    const after = await prisma.project.findUnique({ where: { id: projectId } });
    expect(after?.status).toBe("completed");
  });

  it("refuses to cancel a job that has already finished", async () => {
    const job = await newJob();
    await jobQueue.complete(job.id, null);
    // False, so the API answers "already finished" rather than telling somebody
    // a render stopped when it had in fact delivered.
    expect(await jobQueue.cancel(job.id)).toBe(false);
  });

  it("cancels a job that has not started yet", async () => {
    const job = await newJob();
    expect(await jobQueue.cancel(job.id)).toBe(true);
    // And a worker that claims afterwards must not find it.
    const row = await prisma.job.findUnique({ where: { id: job.id } });
    expect(row?.status).toBe("cancelled");
  });
});
