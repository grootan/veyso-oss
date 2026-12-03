import Fastify from "fastify";
import { prisma } from "@veyso/database";
import { launchTemplates } from "@veyso/core";
import { registerBrandRoutes } from "../src/routes/brand.js";
import { registerLaunchVersionRoutes } from "../src/routes/launch-versions.js";
import { registerErrorHandler } from "../src/errors.js";

/**
 * Both ways into a launch video, and asking for another version.
 *
 * None of this spends anything — the model is only called once the worker
 * picks the job up — so the whole of the flow a person actually touches can be
 * checked for free.
 */
const app = Fastify();
// The real server maps a ZodError to 400; a bare instance does not, and a
// check that reports 500 for a refusal is testing its own scaffolding.
registerErrorHandler(app);
await registerBrandRoutes(app);
await registerLaunchVersionRoutes(app);

const made: string[] = [];
const post = async (url: string, payload: unknown) =>
  app.inject({ method: "POST", url, payload: payload as Record<string, unknown> });

const show = (label: string, response: { statusCode: number; json: () => unknown }) => {
  const body = response.json() as Record<string, unknown>;
  console.info(`${label.padEnd(26)} ${response.statusCode}  ${JSON.stringify(body).slice(0, 150)}`);
  return body;
};

// 1. From a website, with a style chosen by hand.
const chosen = launchTemplates[5];
const fromSite = show(
  `website + ${chosen.id}`,
  await post("/api/launch-video", { website: "veyso.io", templateId: chosen.id }),
);
made.push(String(fromSite.projectId));

// 2. From a sentence, with no style named.
const fromTopic = show(
  "topic, random style",
  await post("/api/launch-video", {
    name: "Acme",
    topic: "Acme pays your invoices the day they arrive, so nobody chases suppliers by hand.",
  }),
);
made.push(String(fromTopic.projectId));

// 3. Neither, which must be refused rather than guessed at.
show("neither (expect 400)", await post("/api/launch-video", { templateId: "neon" }));

try {
  // 4. Another version from an edited script. The first has to finish
  // first, so pretend it did.
  const projectId = String(fromSite.projectId);
  const first = await prisma.launchVersion.findFirstOrThrow({ where: { projectId, number: 1 } });
  await prisma.launchVersion.update({
    where: { id: first.id },
    data: { status: "ready", script: "The first script, as the model wrote it." },
  });
  await prisma.project.update({ where: { id: projectId }, data: { status: "completed" } });
  const script = "Veyso turns a rough screen recording into a finished product demo in minutes.";
  const second = show(
    "v2 from an edited script",
    await post(`/api/projects/${projectId}/versions`, { from: first.id, script }),
  );
  console.info(`  v${String(second.number)} started`);

  // 5. And refused while one is already being made.
  show(
    "v3 while busy (409)",
    await post(`/api/projects/${projectId}/versions`, { from: first.id, message: "Make it darker" }),
  );

  // 6. The rest of the brief carried into the new version, with its look and length.
  const after = await prisma.job.findUniqueOrThrow({ where: { id: String(second.jobId) } });
  const brief = after.payload as Record<string, unknown>;
  console.info(`brief carried            name=${String(brief.name)} look=${String(brief.templateId)}`);
  console.info(
    `                         seconds=${String(brief.seconds)} script=${String(brief.script).slice(0, 40)}…`,
  );
  console.info(
    `                         logo kept=${(brief.logo as Record<string, unknown>)?.kind} free=${String(brief.free)}`,
  );
} catch (error) {
  console.error(`FAILED: ${(error as Error).message}`);
  process.exitCode = 1;
}

await cleanup();

async function cleanup() {
  for (const id of made) await prisma.project.delete({ where: { id } }).catch(() => undefined);
  console.info(`cleaned up ${made.length} project(s)`);
  await app.close();
  await prisma.$disconnect();
}
