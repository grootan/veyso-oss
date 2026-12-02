import Fastify from "fastify";
import { prisma } from "@veyso/database";
import { registerBrandRoutes } from "../src/routes/brand.js";
import { registerErrorHandler } from "../src/errors.js";

/** The colours a film will actually be drawn in, as written onto the job. */
const app = Fastify();
registerErrorHandler(app);
await registerBrandRoutes(app);

const response = await app.inject({
  method: "POST",
  url: "/api/launch-video",
  payload: { name: "Acme", topic: "Acme pays your invoices the day they arrive, so nobody chases suppliers." },
});
const body = response.json() as Record<string, unknown>;
const job = await prisma.job.findFirst({
  where: { projectId: String(body.projectId), type: "launch" },
  orderBy: { createdAt: "desc" },
});
const payload = job?.payload as Record<string, unknown>;
console.info(`template: ${String(payload.templateId)}`);
console.info(`colours:  ${JSON.stringify(payload.colors)}`);

await prisma.project.delete({ where: { id: String(body.projectId) } }).catch(() => undefined);
await app.close();
await prisma.$disconnect();
