import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@veyso/database";

const { buildServer } = await import("@veyso/api");

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

/**
 * Making a new launch video version, through the route.
 */
describe.skipIf(!databaseReachable)("the launch video version routes", () => {
  const tag = Math.random().toString(36).slice(2);
  const projectIds: string[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });

  afterAll(async () => {
    await app?.close();
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });

  const brief = {
    website: "https://acme.example",
    name: "Acme",
    logo: { kind: "wordmark", text: "Acme", family: "Inter", matched: true, wanted: null },
  };

  /** A launch project with one version, made by a job with a real brief. */
  const launch = async (v1: {
    status: "ready" | "failed";
    jobStatus?: "completed" | "failed";
    payload?: Record<string, unknown>;
  }) => {
    const project = await prisma.project.create({
      data: { name: "Acme launch video", kind: "launch", status: "completed" },
    });
    projectIds.push(project.id);
    const job = await prisma.job.create({
      data: {
        projectId: project.id,
        type: "launch",
        status: v1.jobStatus ?? (v1.status === "ready" ? "completed" : "failed"),
        payload: v1.payload ?? brief,
        maxAttempts: 1,
      },
    });
    const version = await prisma.launchVersion.create({
      data: {
        projectId: project.id,
        number: 1,
        jobId: job.id,
        request: "First version",
        status: v1.status,
        script: v1.status === "ready" ? "Acme gets you paid." : null,
        videoKey: v1.status === "ready" ? `renders/${tag}.mp4` : null,
      },
    });
    return { projectId: project.id, v1: version.id };
  };

  const ask = (projectId: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/api/projects/${projectId}/versions`, payload: body });

  it("makes a version from a finished one", async () => {
    const { projectId, v1 } = await launch({ status: "ready" });

    const response = await ask(projectId, { from: v1, message: "Make it darker" });
    expect(response.statusCode).toBe(202);
    const body = response.json() as Record<string, unknown>;
    expect(body).toMatchObject({ number: 2 });
    expect(body).not.toHaveProperty("priceUsd");
    const made = await prisma.launchVersion.findFirst({ where: { projectId, number: 2 } });
    expect(made).toMatchObject({ status: "making", request: "Make it darker" });
  });

  it("lists versions with no price or quote", async () => {
    const { projectId } = await launch({ status: "ready" });
    const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/versions` });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { versions: Record<string, unknown>[] } & Record<string, unknown>;
    for (const key of ["quoteUsd", "balanceUsd", "freeForever"]) expect(body).not.toHaveProperty(key);
    expect(body.versions[0]).not.toHaveProperty("priceUsd");
  });

  it("refuses a second version while one is being made, and goes ahead once that one's job has died", async () => {
    const { projectId, v1 } = await launch({ status: "ready" });

    expect((await ask(projectId, { from: v1, message: "Make it darker" })).statusCode).toBe(202);
    const busy = await ask(projectId, { from: v1, script: "New words." });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: "already_running" });

    // The worker died with the job: the version is settled as failed and the
    // next request is not blocked by it.
    const v2 = await prisma.launchVersion.findFirstOrThrow({ where: { projectId, number: 2 } });
    await prisma.job.update({ where: { id: v2.jobId }, data: { status: "failed", error: "Render crashed" } });

    const again = await ask(projectId, { from: v1, script: "New words." });
    expect(again.statusCode).toBe(202);
    expect(again.json()).toMatchObject({ number: 3 });
    expect((await prisma.launchVersion.findUniqueOrThrow({ where: { id: v2.id } })).status).toBe("failed");
  });

  it("says why a version failed", async () => {
    const { projectId, v1 } = await launch({ status: "ready" });
    expect((await ask(projectId, { from: v1, message: "Make it darker" })).statusCode).toBe(202);
    const v2 = await prisma.launchVersion.findFirstOrThrow({ where: { projectId, number: 2 } });
    await prisma.job.update({
      where: { id: v2.jobId },
      data: {
        status: "failed",
        error: "The model would not write this.\n    at write (launch.ts:1)",
        errorCode: "provider_error",
      },
    });

    const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/versions` });
    const { versions } = response.json() as {
      versions: { number: number; source: string; error: string | null; status: string }[];
    };
    const byNumber = new Map(versions.map((version) => [version.number, version]));
    expect(byNumber.get(1)).toMatchObject({ source: "first", error: null });
    expect(byNumber.get(2)).toMatchObject({
      status: "failed",
      source: "chat",
      error: "The model would not write this.",
    });
  });

  describe("trying a failed first film again", () => {
    const failedBrief = { ...brief, message: "an old chat message" };

    it("refuses a script or a message", async () => {
      const { projectId, v1 } = await launch({ status: "failed", payload: failedBrief });
      for (const change of [{ script: "New words." }, { message: "Make it darker" }]) {
        const response = await ask(projectId, { from: v1, ...change });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ code: "invalid_request" });
      }
    });

    it("makes the same brief again, without the old message", async () => {
      const { projectId, v1 } = await launch({ status: "failed", payload: failedBrief });
      const response = await ask(projectId, { from: v1 });
      expect(response.statusCode).toBe(202);
      expect(response.json()).toMatchObject({ number: 2 });

      const made = await prisma.launchVersion.findFirstOrThrow({ where: { projectId, number: 2 } });
      expect(made).toMatchObject({ request: "Tried again", status: "making" });
      const job = await prisma.job.findUniqueOrThrow({ where: { id: made.jobId } });
      const payload = job.payload as Record<string, unknown>;
      expect(payload).not.toHaveProperty("message");
      expect(payload).not.toHaveProperty("free");
      expect(payload.name).toBe("Acme");
    });
  });
});
