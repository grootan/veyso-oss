import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "@veyso/api";
import { prisma } from "@veyso/database";

const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

let app: FastifyInstance;
let projectId = "";
let jobId = "";
let firstRunId = "";
let secondRunId = "";

const scenes = (script: string) => ({ scenes: [{ index: 0, script, sourceStart: 0, sourceEnd: 5 }] });

beforeAll(async () => {
  app = await buildServer();
  if (!databaseReachable) return;

  const project = await prisma.project.create({ data: { name: "steps api test" } });
  projectId = project.id;
  const job = await prisma.job.create({ data: { projectId, type: "script" } });
  jobId = job.id;

  const first = await prisma.stepRun.create({
    data: {
      projectId,
      jobId,
      step: "script-generated",
      status: "completed",
      startedAt: new Date("2026-08-27T10:00:00Z"),
      finishedAt: new Date("2026-08-27T10:00:08Z"),
      durationMs: 8000,
      summary: { scenes: 1 },
      snapshot: scenes("Hello there"),
      snapshotBytes: 64,
    },
  });
  firstRunId = first.id;

  const second = await prisma.stepRun.create({
    data: {
      projectId,
      jobId,
      step: "script-generated",
      status: "completed",
      startedAt: new Date("2026-08-27T11:00:00Z"),
      finishedAt: new Date("2026-08-27T11:00:07Z"),
      durationMs: 7000,
      summary: { scenes: 1 },
      snapshot: scenes("Hi there friend"),
      snapshotBytes: 68,
    },
  });
  secondRunId = second.id;

  // Cost is attributed by time window, so this event must fall inside the
  // second run's start and finish.
  await prisma.usageEvent.create({
    data: {
      projectId,
      jobId,
      provider: "anthropic",
      kind: "script",
      operation: "script_generation",
      quantity: 1000,
      unit: "tokens",
      costUsd: 0.019,
      createdAt: new Date("2026-08-27T11:00:03Z"),
    },
  });
});

afterAll(async () => {
  await app?.close();
  if (!databaseReachable) return;
  await prisma.project.deleteMany({ where: { id: projectId } });
  await prisma.$disconnect();
});

describe("steps routes validation", () => {
  it("rejects a project id that is not a uuid", async () => {
    const response = await app.inject({ method: "GET", url: "/api/projects/not-a-uuid/steps" });
    expect(response.statusCode).toBe(400);
  });
});

describe.skipIf(!databaseReachable)("steps routes", () => {
  it("lists runs newest first without shipping snapshot payloads", async () => {
    const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/steps` });
    expect(response.statusCode).toBe(200);
    const { runs } = response.json();
    expect(runs).toHaveLength(2);
    expect(runs[0].id).toBe(secondRunId);
    expect(runs[0].hasSnapshot).toBe(true);
    expect(runs[0]).not.toHaveProperty("snapshot");
  });

  it("404s a project that does not exist rather than calling it empty", async () => {
    // An unknown project and a project with no history are not the same answer.
    const response = await app.inject({ method: "GET", url: `/api/projects/${randomUUID()}/steps` });
    expect(response.statusCode).toBe(404);
  });

  it("attributes cost to the run whose window contains the usage event", async () => {
    const { runs } = (await app.inject({ method: "GET", url: `/api/projects/${projectId}/steps` })).json();
    const second = runs.find((run: { id: string }) => run.id === secondRunId);
    const first = runs.find((run: { id: string }) => run.id === firstRunId);
    expect(second.costUsd).toBeCloseTo(0.019);
    expect(first.costUsd).toBe(0);
  });

  it("returns one run with its snapshot", async () => {
    const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/steps/${secondRunId}` });
    expect(response.statusCode).toBe(200);
    expect(response.json().snapshot.scenes[0].script).toBe("Hi there friend");
  });

  it("diffs a run against the previous run of the same step", async () => {
    const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/steps/${secondRunId}/diff` });
    expect(response.statusCode).toBe(200);
    const diff = response.json();
    expect(diff.kind).toBe("scenes");
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0].before).toBe("Hello there");
  });

  it("404s the diff when there is no previous run", async () => {
    const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/steps/${firstRunId}/diff` });
    expect(response.statusCode).toBe(404);
  });

  it("404s a run that belongs to another project", async () => {
    const other = await prisma.project.create({ data: { name: "other" } });
    const response = await app.inject({ method: "GET", url: `/api/projects/${other.id}/steps/${secondRunId}` });
    expect(response.statusCode).toBe(404);
    await prisma.project.delete({ where: { id: other.id } });
  });
});
