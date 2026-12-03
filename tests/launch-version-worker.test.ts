import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@veyso/database";
import { adoptLegacyJob, failVersion, finishVersion } from "../apps/worker/src/versions.js";

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("finishing launch video versions", () => {
  const tag = Math.random().toString(36).slice(2);
  let projectId = "";
  afterAll(async () => {
    if (projectId) await prisma.project.deleteMany({ where: { id: projectId } });
  });

  const version = (number: number, status: string) =>
    prisma.launchVersion.create({
      data: {
        projectId,
        number,
        jobId: `job-${projectId}-${number}`,
        request: `v${number}`,
        status,
        videoKey: `renders/v${number}.mp4`,
      },
    });

  it("marks the version ready and removes the oldest beyond five", async () => {
    projectId = (await prisma.project.create({ data: { name: "Acme launch video", kind: "launch" } })).id;
    for (const n of [1, 2, 3, 4, 5]) await version(n, "ready");
    await version(6, "making");

    const { removed } = await finishVersion({
      jobId: `job-${projectId}-6`,
      key: "renders/v6.mp4",
      thumbnailKey: null,
      durationSeconds: 70,
      script: "New words.",
    });

    expect(removed).toBe(1);
    const rows = await prisma.launchVersion.findMany({ where: { projectId }, orderBy: { number: "asc" } });
    expect(rows.map((row) => row.status)).toEqual(["removed", "ready", "ready", "ready", "ready", "ready"]);
    expect(rows[0].removedAt).not.toBeNull();
    expect(rows[5]).toMatchObject({ videoKey: "renders/v6.mp4", script: "New words.", durationSeconds: 70 });
  });

  it("keeps the page the picture was drawn from, for a language to translate", async () => {
    await version(40, "making");
    await finishVersion({
      jobId: `job-${projectId}-40`,
      key: "renders/v40.mp4",
      thumbnailKey: null,
      durationSeconds: 50,
      script: "Words.",
      page: {
        key: "launch-pages/p8.html",
        kind: "page",
        templateId: "neon",
        screenCharacters: 21,
        screenTexts: [
          { text: "Meet Acme", typed: false },
          { text: "{1} invoices", typed: false },
        ],
      },
    });
    expect(await prisma.launchVersion.findUnique({ where: { jobId: `job-${projectId}-40` } })).toMatchObject({
      status: "ready",
      pageKey: "launch-pages/p8.html",
      pageKind: "page",
      templateId: "neon",
      screenCharacters: 21,
      screenTexts: [
        { text: "Meet Acme", typed: false },
        { text: "{1} invoices", typed: false },
      ],
    });
  });

  it("fails a version without touching the others, and keeps the project usable", async () => {
    await version(7, "making");
    await failVersion(`job-${projectId}-7`, projectId);
    const failed = await prisma.launchVersion.findUnique({ where: { jobId: `job-${projectId}-7` } });
    expect(failed?.status).toBe("failed");
    expect(await prisma.launchVersion.count({ where: { projectId, status: "ready" } })).toBe(5);
    expect((await prisma.project.findUnique({ where: { id: projectId } }))?.status).toBe("completed");
  });

  it("does nothing for a launch job that has no version", async () => {
    expect(
      await finishVersion({
        jobId: `legacy-job-${tag}`,
        key: "k",
        thumbnailKey: null,
        durationSeconds: 1,
        script: null,
      }),
    ).toEqual({ removed: 0, finished: false });
  });

  it("leaves a version settled as failed alone, and says it was not finished", async () => {
    await version(8, "failed");
    expect(
      await finishVersion({
        jobId: `job-${projectId}-8`,
        key: "renders/v8.mp4",
        thumbnailKey: null,
        durationSeconds: 70,
        script: "Late words.",
      }),
    ).toEqual({ removed: 0, finished: false });
    const row = await prisma.launchVersion.findUnique({ where: { jobId: `job-${projectId}-8` } });
    expect(row?.status).toBe("failed");
    expect(await prisma.launchVersion.count({ where: { projectId, status: "ready" } })).toBe(5);
  });

  it("keeps the project processing when another version is being made", async () => {
    await version(9, "making");
    await version(10, "making");
    await prisma.project.update({ where: { id: projectId }, data: { status: "processing" } });
    await failVersion(`job-${projectId}-9`, projectId);
    expect((await prisma.launchVersion.findUnique({ where: { jobId: `job-${projectId}-9` } }))?.status).toBe("failed");
    expect((await prisma.project.findUnique({ where: { id: projectId } }))?.status).toBe("processing");
  });
});

describe.skipIf(!databaseReachable)("a launch job queued before versions existed", () => {
  const tag = Math.random().toString(36).slice(2);
  const projectIds: string[] = [];
  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });
  const project = async () => {
    const id = (await prisma.project.create({ data: { name: "Acme launch video", kind: "launch" } })).id;
    projectIds.push(id);
    return id;
  };

  it("is given v1 when it lands on a project with none, and finishes it ready", async () => {
    const projectId = await project();
    const jobId = `legacy-${tag}-a`;
    const adopted = await adoptLegacyJob({ jobId, projectId });
    expect(adopted).toMatchObject({ number: 1, request: "First version", status: "making" });

    const finished = await finishVersion({
      jobId,
      key: "renders/a.mp4",
      thumbnailKey: null,
      durationSeconds: 50,
      script: null,
    });
    expect(finished.finished).toBe(true);
    expect((await prisma.launchVersion.findUnique({ where: { jobId } }))?.status).toBe("ready");
  });

  it("takes the next number after the versions a project already has", async () => {
    const projectId = await project();
    await prisma.launchVersion.create({
      data: { projectId, number: 1, jobId: `legacy-${tag}-b1`, request: "First version", status: "ready" },
    });
    const adopted = await adoptLegacyJob({ jobId: `legacy-${tag}-b2`, projectId });
    expect(adopted).toMatchObject({ number: 2, request: "Your changes", status: "making" });
  });

  it("keeps the version the deploy's backfill already gave it", async () => {
    const projectId = await project();
    const jobId = `legacy-${tag}-c`;
    const backfilled = await prisma.launchVersion.create({
      data: { projectId, number: 1, jobId, request: "First version", status: "making" },
    });
    expect((await adoptLegacyJob({ jobId, projectId }))?.id).toBe(backfilled.id);
    expect(await prisma.launchVersion.count({ where: { projectId } })).toBe(1);
  });
});
