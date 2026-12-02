import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "@veyso/api";
import { prisma } from "@veyso/database";

/**
 * Running the pipeline again on a recording that is already here.
 *
 * Until this existed, the only thing that started processing was an upload —
 * so a project that failed for any reason was a dead end, and the message the
 * length gate shows ("the recording is saved, so you will not have to make it
 * again") was a promise with nothing behind it.
 *
 * What is worth pinning is the two refusals, because both protect something
 * real: starting a second job would race the first over the same rows, and a
 * project with no recording has nothing to process.
 */
const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

const suite = databaseReachable ? describe : describe.skip;
let app: FastifyInstance;
const madeProjects: string[] = [];

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app?.close();
  if (!databaseReachable) return;
  await prisma.project.deleteMany({ where: { id: { in: madeProjects } } });
  await prisma.$disconnect();
});

async function makeProject(withSource: boolean): Promise<string> {
  const project = await prisma.project.create({
    data: { name: `reprocess test ${randomUUID()}`, status: "failed" },
    select: { id: true },
  });
  madeProjects.push(project.id);

  if (withSource) {
    await prisma.videoAsset.create({
      data: {
        projectId: project.id,
        key: `test/${randomUUID()}.webm`,
        kind: "source",
        filename: "a.webm",
        mimeType: "video/webm",
        sizeBytes: 1,
      },
    });
  }
  return project.id;
}

const post = (id: string) => app.inject({ method: "POST", url: `/api/projects/${id}/process?narrate=0` });

suite("reprocessing", () => {
  it("refuses a project with no recording in it", async () => {
    // The way out of a failed upload is the upload, not this.
    const id = await makeProject(false);
    const response = await post(id);

    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("no_source");
  });

  it("refuses while a job is already under way", async () => {
    // A second job would race the first and both would write the same rows.
    // `queued` counts: it has not started, but it will.
    const id = await makeProject(true);
    await prisma.job.create({ data: { projectId: id, type: "process", status: "queued" } });

    const response = await post(id);

    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("already_processing");
  });

  it("queues the work and puts the project back where the pipeline starts", async () => {
    const id = await makeProject(true);
    const response = await post(id);

    expect(response.statusCode).toBe(202);

    const queued = await prisma.job.findFirst({ where: { projectId: id, type: "process" } });
    expect(queued?.status).toBe("queued");

    // Left as `failed`, the screen would go on showing the failure underneath
    // a job that had already started working.
    const project = await prisma.project.findUnique({ where: { id }, select: { status: true } });
    expect(project?.status).toBe("uploaded");
  });
});
