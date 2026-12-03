import { afterAll, describe, expect, it } from "vitest";
import { WORKER_STOPPED, failDeadJobs, prisma } from "@veyso/database";

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

/**
 * A job whose worker died with no attempts left: the sweep fails it, once.
 */
describe.skipIf(!databaseReachable)("dead jobs", () => {
  const tag = Math.random().toString(36).slice(2);
  const projectIds: string[] = [];
  const longAgo = new Date(Date.now() - 60 * 60_000);

  async function job(data: {
    attemptCount: number;
    maxAttempts: number;
    lockedAt: Date;
    type?: "process" | "translate";
  }) {
    const project = await prisma.project.create({ data: { name: `dead-${tag}`, kind: "demo", status: "processing" } });
    projectIds.push(project.id);
    return prisma.job.create({
      data: { projectId: project.id, type: data.type ?? "process", status: "processing", ...data },
    });
  }

  afterAll(async () => {
    await prisma.job.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });

  it("fails a quiet job with no attempts left, once, and leaves the rest alone", async () => {
    const dead = await job({ attemptCount: 3, maxAttempts: 3, lockedAt: longAgo });
    const retrying = await job({ attemptCount: 1, maxAttempts: 3, lockedAt: longAgo });
    const alive = await job({ attemptCount: 3, maxAttempts: 3, lockedAt: new Date() });

    const failed = await failDeadJobs({ projectIds });
    expect(failed.map((one) => one.id)).toEqual([dead.id]);
    const row = await prisma.job.findUniqueOrThrow({ where: { id: dead.id } });
    expect(row).toMatchObject({ status: "failed", errorCode: WORKER_STOPPED, lockedAt: null });
    expect(row.failedAt).not.toBeNull();

    // Two workers sweeping: the second finds nothing left to fail.
    expect(await failDeadJobs({ projectIds })).toEqual([]);
    for (const id of [retrying.id, alive.id]) {
      expect((await prisma.job.findUniqueOrThrow({ where: { id } })).status).toBe("processing");
    }
  });

  it("does not take a job a person cancelled for a dead one", async () => {
    const cancelled = await job({ attemptCount: 1, maxAttempts: 3, lockedAt: new Date(), type: "translate" });
    await prisma.job.update({ where: { id: cancelled.id }, data: { status: "cancelled" } });
    expect(await failDeadJobs({ projectIds: [cancelled.projectId] })).toEqual([]);
  });
});
