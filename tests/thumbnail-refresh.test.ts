import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@veyso/database";

/**
 * Keeping the dashboard thumbnail honest after an edit.
 *
 * It was taken once, during processing, and never again — so a project whose
 * title card was retitled or recoloured went on showing the version nobody had
 * touched. Saving the timeline now queues a job to re-photograph it.
 *
 * The thing worth testing is the debounce, because getting it wrong is
 * invisible until the queue is full: the editor autosaves, so a minute of
 * typing would otherwise enqueue a job per keystroke-pause.
 */
const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("queueing a thumbnail refresh", () => {
  const madeProjects: string[] = [];

  const project = async () => {
    const row = await prisma.project.create({ data: { name: "A demo", status: "ready" } });
    madeProjects.push(row.id);
    return row.id;
  };

  afterAll(async () => {
    if (madeProjects.length > 0) {
      await prisma.job.deleteMany({ where: { projectId: { in: madeProjects } } });
      await prisma.project.deleteMany({ where: { id: { in: madeProjects } } });
    }
  });

  /** What the save route does, as the route does it. */
  const queueIfIdle = async (projectId: string) => {
    const alreadyQueued = await prisma.job.findFirst({
      where: { projectId, type: "thumbnail", status: { in: ["queued", "processing"] } },
      select: { id: true },
    });
    if (!alreadyQueued) await prisma.job.create({ data: { projectId, type: "thumbnail", maxAttempts: 1 } });
  };

  it("queues one job for a save", async () => {
    const projectId = await project();
    await queueIfIdle(projectId);

    expect(await prisma.job.count({ where: { projectId, type: "thumbnail" } })).toBe(1);
  });

  it("does not queue a second while one is waiting", async () => {
    // Ten autosaves during a minute of typing must not become ten renders.
    // The job reads the timeline when it runs rather than from its payload, so
    // the one already queued covers every save made before it starts.
    const projectId = await project();
    for (let i = 0; i < 10; i++) await queueIfIdle(projectId);

    expect(await prisma.job.count({ where: { projectId, type: "thumbnail" } })).toBe(1);
  });

  it("does not queue a second while one is running", async () => {
    const projectId = await project();
    await queueIfIdle(projectId);
    await prisma.job.updateMany({ where: { projectId, type: "thumbnail" }, data: { status: "processing" } });

    await queueIfIdle(projectId);
    expect(await prisma.job.count({ where: { projectId, type: "thumbnail" } })).toBe(1);
  });

  it("queues again once the last one has finished", async () => {
    // The next edit after a refresh has completed does need its own render —
    // otherwise the first edit would be the only one that ever counted.
    const projectId = await project();
    await queueIfIdle(projectId);
    await prisma.job.updateMany({ where: { projectId, type: "thumbnail" }, data: { status: "completed" } });

    await queueIfIdle(projectId);
    expect(await prisma.job.count({ where: { projectId, type: "thumbnail" } })).toBe(2);
  });

  it("queues again after one has failed", async () => {
    // A browser that would not start should not stop the thumbnail ever
    // updating again.
    const projectId = await project();
    await queueIfIdle(projectId);
    await prisma.job.updateMany({ where: { projectId, type: "thumbnail" }, data: { status: "failed" } });

    await queueIfIdle(projectId);
    expect(await prisma.job.count({ where: { projectId, type: "thumbnail" } })).toBe(2);
  });

  it("keeps one project's refresh out of another's", async () => {
    const first = await project();
    const second = await project();

    await queueIfIdle(first);
    await queueIfIdle(second);

    expect(await prisma.job.count({ where: { projectId: first, type: "thumbnail" } })).toBe(1);
    expect(await prisma.job.count({ where: { projectId: second, type: "thumbnail" } })).toBe(1);
  });
});
