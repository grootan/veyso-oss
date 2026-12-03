import Fastify from "fastify";
import { prisma } from "@veyso/database";
import { registerBrandRoutes } from "../src/routes/brand.js";

/**
 * The hand-off, end to end, without spending anything.
 *
 * The endpoint scrapes and enqueues; no model is called until the worker picks
 * the job up. So the part that has to be instant — onboarding not waiting —
 * can be proven on its own, which is the whole point of it being a separate
 * step.
 */
const site = process.argv[2] ?? "veyso.io";
const app = Fastify();
await registerBrandRoutes(app);

const started = Date.now();
const response = await app.inject({ method: "POST", url: "/api/launch-video", payload: { website: site } });
const elapsed = Date.now() - started;

console.info(`status:     ${response.statusCode} in ${elapsed}ms`);
const body = response.json() as Record<string, unknown>;
console.info(`project:    ${body.projectId}`);
console.info(`name:       ${body.name}`);
console.info(`page text:  ${body.foundPageText ? "found" : "none (JavaScript shell)"}`);

const project = await prisma.project.findUnique({
  where: { id: String(body.projectId) },
  include: { jobs: true },
});
console.info(`kind:       ${project?.kind}`);
console.info(`status:     ${project?.status}`);
const job = project?.jobs[0];
console.info(`job:        ${job?.type} / ${job?.status} / maxAttempts ${job?.maxAttempts}`);
const payload = job?.payload as Record<string, unknown> | undefined;
const logo = payload?.logo as Record<string, unknown> | undefined;
console.info(`payload:    ${String(payload?.pageText ?? "").length} chars of page text, logo=${logo?.kind}`);

// Leave nothing behind: this is somebody's dev database.
await prisma.project.delete({ where: { id: String(body.projectId) } });
console.info("cleaned up");
await app.close();
await prisma.$disconnect();
