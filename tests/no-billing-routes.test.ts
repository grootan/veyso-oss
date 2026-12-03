import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "@veyso/api";
import { prisma } from "@veyso/database";

/**
 * A self-hosted install has nothing to bill: no billing, Stripe or interest
 * routes, and no credit gate in front of making a project.
 */
let app: FastifyInstance;
const created: string[] = [];

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  if (created.length > 0) await prisma.project.deleteMany({ where: { id: { in: created } } });
  await app?.close();
  await prisma.$disconnect();
});

describe("no billing routes", () => {
  it("billing, Stripe and interest routes are gone", async () => {
    for (const [method, url] of [
      ["GET", "/api/billing"],
      ["POST", "/api/stripe/webhook"],
      ["POST", "/api/interest"],
    ] as const) {
      const response = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
      expect(response.statusCode, `${method} ${url}`).toBe(404);
    }
  });

  it("creating a project never asks for credit", async () => {
    const response = await app.inject({ method: "POST", url: "/api/projects", payload: { name: "No credit needed" } });
    expect(response.statusCode).toBeGreaterThanOrEqual(200);
    expect(response.statusCode).toBeLessThan(300);
    expect(response.statusCode).not.toBe(402);
    created.push(response.json().id as string);
  });

  it("admin routes are gone", async () => {
    for (const url of ["/api/admin/me", "/api/admin/teams", "/api/admin/teams/org_x", "/api/admin/jobs/job_x"]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode, `GET ${url}`).toBe(404);
    }
  });
});
