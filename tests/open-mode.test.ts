import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@veyso/database";
import { buildServer } from "@veyso/api";

const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

describe.skipIf(!databaseReachable)("the API is open: no login, no accounts, no pairing", () => {
  const projectIds: string[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });
  afterAll(async () => {
    await app?.close();
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });

  it("any request can list and open projects with no Authorization header", async () => {
    const list = await app.inject({ method: "GET", url: "/api/projects" });
    expect(list.statusCode).toBe(200);

    const made = await app.inject({ method: "POST", url: "/api/projects", payload: { name: `open ${randomUUID()}` } });
    expect(made.statusCode).toBe(201);
    const { id } = made.json() as { id: string };
    projectIds.push(id);

    expect((await app.inject({ method: "GET", url: `/api/projects/${id}` })).statusCode).toBe(200);
  });

  it("a project that does not exist is a 404", async () => {
    expect((await app.inject({ method: "GET", url: `/api/projects/${randomUUID()}` })).statusCode).toBe(404);
  });

  it("a stale x-veyso-token header is ignored", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { "x-veyso-token": "stale" },
      payload: { name: `stale ${randomUUID()}` },
    });
    expect(response.statusCode).toBe(201);
    projectIds.push((response.json() as { id: string }).id);
  });

  it("recorder ping answers without a token", async () => {
    const response = await app.inject({ method: "GET", url: "/api/recorder/ping" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });

  it("token and me routes are gone", async () => {
    expect((await app.inject({ method: "POST", url: "/api/recorder/token" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/recorder/me" })).statusCode).toBe(404);
  });

  it("PropelAuth webhook is gone", async () => {
    expect((await app.inject({ method: "POST", url: "/api/propelauth/webhook", payload: {} })).statusCode).toBe(404);
  });
});
