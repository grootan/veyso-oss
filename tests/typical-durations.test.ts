import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma, typicalDurations } from "@veyso/database";

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("typical durations", () => {
  const tag = Math.random().toString(36).slice(2);
  const projectIds: string[] = [];
  const base = new Date("2026-10-01T10:00:00Z").getTime();

  async function project(seconds: number | null): Promise<string> {
    const made = await prisma.project.create({ data: { name: `eta-${tag}`, kind: "demo", status: "ready" } });
    projectIds.push(made.id);
    if (seconds !== null) {
      await prisma.videoAsset.create({
        data: {
          projectId: made.id,
          key: `eta-${tag}-${made.id}`,
          filename: "a.mp4",
          mimeType: "video/mp4",
          sizeBytes: 1n,
          durationSeconds: seconds,
          kind: "source",
        },
      });
    }
    return made.id;
  }

  async function job(
    projectId: string,
    type: "launch" | "process" | "render" | "translate",
    seconds: number,
    i: number,
    payload?: { renderedBy: string },
  ) {
    const startedAt = new Date(base + i * 3_600_000);
    await prisma.job.create({
      data: {
        projectId,
        type,
        status: "completed",
        progress: 1,
        ...(payload ? { payload } : {}),
        startedAt,
        completedAt: new Date(startedAt.getTime() + seconds * 1000),
      },
    });
  }

  beforeAll(async () => {
    const plain = await project(null);
    for (const [i, s] of [300, 400, 500, 900].entries()) await job(plain, "launch", s, i);
    for (const [i, s] of [30, 40].entries()) await job(plain, "translate", s, i);
    const minute = await project(60);
    for (const [i, s] of [30, 60, 90].entries()) await job(minute, "process", s, i);
    const unmeasured = await project(null);
    await job(unmeasured, "process", 5000, 10);
  });

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });

  it("takes the median of the fixed kinds", async () => {
    const typical = await typicalDurations({ projectIds });
    expect(typical.seconds.launch).toBe(450);
  });

  it("leaves out a kind with fewer than three finished", async () => {
    const typical = await typicalDurations({ projectIds });
    expect(typical.seconds.translate).toBeUndefined();
  });

  it("scales processing by the video's length, skipping videos of unknown length", async () => {
    const typical = await typicalDurations({ projectIds });
    expect(typical.perVideoSecond.process).toBe(1);
    expect(typical.perVideoSecond.render).toBeUndefined();
  });

  it("leaves browser exports out of the render median", async () => {
    // A browser export is recorded as a finished render that took no time on
    // our side; counting it would make every server export look slow.
    const video = await project(100);
    for (const [i, s] of [100, 200, 300].entries()) await job(video, "render", s, 200 + i);
    for (let i = 0; i < 5; i += 1) await job(video, "render", 1, 300 + i, { renderedBy: "browser" });
    expect((await typicalDurations({ projectIds })).perVideoSecond.render).toBe(2);
  });

  it("only looks at the last twenty", async () => {
    const recent = await project(null);
    for (let i = 0; i < 20; i += 1) await job(recent, "launch", 100, 100 + i);
    expect((await typicalDurations({ projectIds })).seconds.launch).toBe(100);
  });
});
