import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { jobQueue, pendingWork, prisma, type Job } from "@veyso/database";

/**
 * What the API reads before it wakes a worker. Each condition has to be the
 * one the worker's own claim or sweep uses: count a job the worker would not
 * take and a machine starts for nothing; miss one it would and the job waits
 * for a user to click something.
 */
const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

const suite = databaseReachable ? describe : describe.skip;

async function makeProject(): Promise<string> {
  const project = await prisma.project.create({
    data: { name: `pending work test ${randomUUID()}` },
    select: { id: true },
  });
  return project.id;
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

async function makeJob(projectId: string, data: Partial<Job>): Promise<void> {
  await prisma.job.create({ data: { projectId, type: "render", payload: {}, maxAttempts: 3, ...data } as never });
}

afterAll(async () => {
  if (!databaseReachable) return;
  await prisma.project.deleteMany({ where: { name: { startsWith: "pending work test " } } });
  await prisma.$disconnect();
});

suite("counting the work a worker would find", () => {
  it("finds nothing in a project with no jobs", async () => {
    const project = await makeProject();
    expect(await pendingWork({ projectIds: [project] })).toEqual({
      claimable: 0,
      running: 0,
      deadJobs: false,
    });
  });

  it("counts a queued job", async () => {
    const project = await makeProject();
    await makeJob(project, { status: "queued" });
    expect((await pendingWork({ projectIds: [project] })).claimable).toBe(1);
  });

  it("counts a job whose worker went quiet, while it has attempts left", async () => {
    const project = await makeProject();
    await makeJob(project, { status: "processing", attemptCount: 1, lockedAt: minutesAgo(20) });
    expect(await pendingWork({ projectIds: [project] })).toMatchObject({ claimable: 1, deadJobs: false });
  });

  it("calls a quiet job with no attempts left dead, not claimable", async () => {
    const project = await makeProject();
    await makeJob(project, { status: "processing", attemptCount: 3, lockedAt: minutesAgo(20) });
    expect(await pendingWork({ projectIds: [project] })).toMatchObject({ claimable: 0, deadJobs: true });
  });

  it("counts a job that is running as running, not as waiting", async () => {
    const project = await makeProject();
    await makeJob(project, { status: "processing", attemptCount: 1, lockedAt: minutesAgo(1) });
    await makeJob(project, { status: "processing", attemptCount: 3, lockedAt: minutesAgo(1) });
    expect(await pendingWork({ projectIds: [project] })).toMatchObject({ claimable: 0, running: 2, deadJobs: false });
  });

  it("leaves finished jobs alone", async () => {
    const project = await makeProject();
    for (const status of ["completed", "failed", "cancelled"] as const) {
      await makeJob(project, { status, attemptCount: 3, lockedAt: minutesAgo(20) });
    }
    expect(await pendingWork({ projectIds: [project] })).toMatchObject({ claimable: 0, deadJobs: false });
  });
});

suite("hearing that a job was added", () => {
  it("tells a listener after the row is written", async () => {
    const project = await makeProject();
    let calls = 0;
    let rowsWhenTold: Promise<number> | null = null;
    const stop = jobQueue.onEnqueued(() => {
      calls += 1;
      rowsWhenTold = prisma.job.count({ where: { projectId: project } });
    });
    await jobQueue.enqueue({ projectId: project, type: "render" });
    stop();
    expect(calls).toBe(1);
    expect(await rowsWhenTold).toBe(1);
  });

  it("tells listeners about jobs a route wrote in its own transaction, when it says so", () => {
    let calls = 0;
    const stop = jobQueue.onEnqueued(() => {
      calls += 1;
    });
    jobQueue.announce();
    stop();
    expect(calls).toBe(1);
  });

  it("adds the job even when a listener throws", async () => {
    const project = await makeProject();
    const stop = jobQueue.onEnqueued(() => {
      throw new Error("listener broke");
    });
    const job = await jobQueue.enqueue({ projectId: project, type: "render" });
    stop();
    expect(job.projectId).toBe(project);
  });

  it("stops telling a listener once it unsubscribes", async () => {
    const project = await makeProject();
    let calls = 0;
    const stop = jobQueue.onEnqueued(() => {
      calls += 1;
    });
    stop();
    await jobQueue.enqueue({ projectId: project, type: "render" });
    expect(calls).toBe(0);
  });
});
