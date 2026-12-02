import { rm } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@veyso/database";

/** Stored files go to a folder of their own, set before the API makes its storage. */
const folders = vi.hoisted(() => {
  const base = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/veyso-eta-${Date.now()}`;
  process.env.LOCAL_STORAGE_PATH = `${base}/storage`;
  process.env.WORK_DIR = `${base}/work`;
  return { base };
});

const { buildServer } = await import("@veyso/api");

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("time left on the API", () => {
  let app: FastifyInstance;
  const projectIds: string[] = [];
  // The feed lists the oldest active jobs first, across every project. These
  // are dated before anything else so a database that has other work in it
  // still shows them.
  const oldest = new Date(0);

  beforeAll(async () => {
    app = await buildServer();
  });
  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await app.close();
    await rm(folders.base, { recursive: true, force: true });
  });

  it("says what each running job is doing and how long is left", async () => {
    const project = await prisma.project.create({
      data: { name: "Eta demo", kind: "demo", status: "processing" },
    });
    projectIds.push(project.id);
    await prisma.job.create({
      data: {
        projectId: project.id,
        type: "process",
        status: "processing",
        step: "transcribed",
        progress: 0.05,
        startedAt: new Date(),
        lockedAt: new Date(),
        createdAt: oldest,
      },
    });
    const response = await app.inject({ method: "GET", url: "/api/jobs/active" });
    const mine = response.json().active.find((job: { projectId: string }) => job.projectId === project.id);
    expect(mine.label).toBe("Processing the recording");
    expect(mine.eta).toEqual({ kind: "typical", seconds: expect.any(Number) });
  });

  it("names the language a language job is making", async () => {
    const project = await prisma.project.create({
      data: { name: "Eta lang", kind: "demo", status: "completed" },
    });
    projectIds.push(project.id);
    const job = await prisma.job.create({
      data: {
        projectId: project.id,
        type: "language_voice",
        status: "processing",
        step: "voicing",
        progress: 0.4,
        startedAt: new Date(),
        lockedAt: new Date(),
        createdAt: oldest,
      },
    });
    const row = await prisma.videoLanguage.create({
      data: {
        projectId: project.id,
        language: "de",
        status: "voicing",
        sourceFingerprint: "fp",
        jobId: job.id,
      },
    });
    await prisma.job.update({ where: { id: job.id }, data: { payload: { languageId: row.id } } });
    const response = await app.inject({ method: "GET", url: "/api/jobs/active" });
    const mine = response.json().active.find((one: { id: string }) => one.id === job.id);
    expect(mine.label).toBe("German · Voicing the script");
  });

  it("gives the processing screen its time left, and the job it belongs to", async () => {
    const project = await prisma.project.create({
      data: { name: "Eta status", kind: "demo", status: "processing" },
    });
    projectIds.push(project.id);
    const job = await prisma.job.create({
      data: {
        projectId: project.id,
        type: "process",
        status: "processing",
        progress: 0.05,
        startedAt: new Date(),
        lockedAt: new Date(),
      },
    });
    const response = await app.inject({ method: "GET", url: `/api/projects/${project.id}/status` });
    expect(response.json().eta).toMatchObject({ kind: "typical" });
    expect(response.json().jobId).toBe(job.id);
  });

  it("names the render job an export belongs to", async () => {
    const project = await prisma.project.create({
      data: { name: "Eta render", kind: "demo", status: "rendering" },
    });
    projectIds.push(project.id);
    const job = await prisma.job.create({
      data: {
        projectId: project.id,
        type: "render",
        status: "processing",
        progress: 0.3,
        startedAt: new Date(),
        lockedAt: new Date(),
      },
    });
    const render = await prisma.renderJob.create({
      data: { projectId: project.id, jobId: job.id, width: 1280, height: 720, fps: 30, timelineSnapshot: {} },
    });
    const current = await app.inject({
      method: "GET",
      url: `/api/projects/${project.id}/render/current`,
    });
    expect(current.json().jobId).toBe(job.id);
    const one = await app.inject({
      method: "GET",
      url: `/api/projects/${project.id}/render/${render.id}`,
    });
    expect(one.json().jobId).toBe(job.id);
  });
});
