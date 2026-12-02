import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { detectKeepTerms } from "@veyso/core";
import { Prisma, loadDemoSource, prisma } from "@veyso/database";
import { projectId, requireProject } from "./projects.js";

/**
 * The words every translation of a project keeps exactly as written: the
 * product's name and the names its script mentions. Found from the script
 * until the customer edits the list; then theirs, until they reset it.
 */

const body = z.object({
  /** The list to keep, or null to go back to the found one. */
  terms: z.array(z.string().trim().min(1).max(60)).max(40).nullable(),
});

/** What the project's script says and is called, to find the names in. */
async function scriptOf(project: {
  id: string;
  name: string;
  kind: string;
}): Promise<{ script: string; productName: string }> {
  if (project.kind === "launch") {
    const newest = await prisma.launchVersion.findFirst({
      where: { projectId: project.id, status: "ready" },
      orderBy: { number: "desc" },
      select: { script: true, jobId: true },
    });
    const made = newest
      ? await prisma.job.findUnique({ where: { id: newest.jobId }, select: { payload: true } })
      : null;
    const named = (made?.payload as { name?: unknown } | null)?.name;
    return {
      script: newest?.script ?? "",
      productName: typeof named === "string" && named.trim() ? named.trim() : project.name,
    };
  }
  const demo = await loadDemoSource(project.id);
  return { script: (demo?.lines ?? []).map((line) => line.english).join(" "), productName: project.name };
}

const savedList = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : null;

export async function registerKeepTermsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/projects/:id/keep-terms", async (request) => {
    const project = await requireProject(projectId(request.params));
    const saved = savedList((project as { keepTerms?: unknown }).keepTerms);
    const { script, productName } = await scriptOf(project);
    return {
      terms: saved ?? detectKeepTerms(script, productName),
      /** The customer's own list, rather than the found one. */
      custom: saved !== null,
      productName,
    };
  });

  app.put("/api/projects/:id/keep-terms", async (request) => {
    const project = await requireProject(projectId(request.params));
    const { terms } = body.parse(request.body);
    const unique = terms === null ? null : [...new Map(terms.map((one) => [one.toLowerCase(), one])).values()];
    await prisma.project.update({
      where: { id: project.id },
      data: { keepTerms: unique === null ? Prisma.DbNull : unique },
    });
    const { script, productName } = await scriptOf(project);
    return { terms: unique ?? detectKeepTerms(script, productName), custom: unique !== null, productName };
  });
}
