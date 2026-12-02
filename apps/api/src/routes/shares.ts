import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError, languageByCode, leadsCsv, newSlug, shareStats, type LeadRow, type ViewRow } from "@veyso/core";
import { Prisma, prisma, type Share } from "@veyso/database";
import { contentDisposition } from "@veyso/media";
import { playable } from "../share-films.js";
import { projectId, requireProject } from "./projects.js";

/**
 * Managing a project's share: the settings, publishing, a new link, and what
 * the Share section shows of views and emails. The public side is
 * `public-shares.ts`; everything here goes through `requireProject`, so
 * another team's project is a 404.
 */

const PAGE_SIZE = 50;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

interface VersionRef {
  id: string;
  number: number;
}

export interface ShareSettings {
  slug: string;
  published: boolean;
  startIn: "viewer" | "source";
  subtitlesWhenMuted: boolean;
  emailGate: boolean;
  version: { chosen: VersionRef | null; playing: VersionRef | null; ready: VersionRef[] } | null;
  languages: { code: string; nativeName: string }[];
  notExported: { code: string; nativeName: string }[];
  canPublish: boolean;
  reason: string | null;
  linkPath: string;
  embedPath: string;
  /** Every view counted, all time: what the project nav says beside Views. A count, not the rows. */
  views: number;
}

const patchBody = z
  .object({
    published: z.boolean(),
    startIn: z.enum(["viewer", "source"]),
    subtitlesWhenMuted: z.boolean(),
    emailGate: z.boolean(),
    launchVersionId: z.string().uuid(),
  })
  .partial();

const statsQuery = z.object({ range: z.enum(["30d", "all"]).default("30d") });
const leadsQuery = z.object({ page: z.coerce.number().int().min(1).default(1) });

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/** Runs `attempt` with a new slug, and once more with another if that one was taken. */
async function withNewSlug<T>(attempt: (slug: string) => Promise<T>): Promise<T> {
  try {
    return await attempt(newSlug());
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return attempt(newSlug());
  }
}

async function shareOf(project: { id: string }): Promise<Share> {
  const found = await prisma.share.findUnique({ where: { projectId: project.id } });
  if (found) return found;
  try {
    return await withNewSlug((slug) => prisma.share.create({ data: { projectId: project.id, slug } }));
  } catch (error) {
    // Two first calls at once: the other one made the row.
    const raced = await prisma.share.findUnique({ where: { projectId: project.id } });
    if (raced) return raced;
    throw error;
  }
}

const named = (code: string) => {
  const language = languageByCode(code);
  return { code, nativeName: language?.nativeName ?? code };
};

async function settingsOf(project: { id: string; kind: string }, share: Share): Promise<ShareSettings> {
  const films = await playable(share);
  const launch = project.kind === "launch";

  let version: ShareSettings["version"] = null;
  if (launch) {
    const chosen = share.launchVersionId
      ? await prisma.launchVersion.findFirst({
          where: { id: share.launchVersionId, projectId: project.id },
          select: { id: true, number: true },
        })
      : null;
    const ready = await prisma.launchVersion.findMany({
      where: { projectId: project.id, status: "ready" },
      orderBy: { number: "desc" },
      select: { id: true, number: true },
    });
    version = { chosen, playing: films?.version ?? null, ready };
  }

  const missing = await prisma.videoLanguage.findMany({
    where: {
      projectId: project.id,
      launchVersionId: launch ? (films?.version?.id ?? "none") : null,
      status: "ready",
      videoKey: null,
    },
    orderBy: { createdAt: "asc" },
    select: { language: true },
  });

  return {
    slug: share.slug,
    published: share.published,
    startIn: share.startIn === "source" ? "source" : "viewer",
    subtitlesWhenMuted: share.subtitlesWhenMuted,
    emailGate: share.emailGate,
    version,
    languages: films ? films.films.map(({ code, nativeName }) => ({ code, nativeName })) : [],
    notExported: missing.map((row) => named(row.language)),
    canPublish: films !== null,
    reason: films ? null : "Export the video first",
    linkPath: `/v/${share.slug}`,
    embedPath: `/e/${share.slug}`,
    views: await prisma.shareView.count({ where: { shareId: share.id } }),
  };
}

const percentOf = (watched: number, duration: number): number =>
  duration > 0 ? Math.round(Math.min(1, watched / duration) * 100) : 0;

/** The leads of a share, newest first, with what their views add up to. */
async function leadRows(shareId: string, page?: number): Promise<LeadRow[]> {
  const leads = await prisma.shareLead.findMany({
    where: { shareId },
    orderBy: [{ firstSeenAt: "desc" }, { id: "asc" }],
    ...(page ? { skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE } : {}),
  });
  const views = await prisma.shareView.findMany({
    where: { leadId: { in: leads.map((lead) => lead.id) } },
    select: { leadId: true, watchedSeconds: true, durationSeconds: true },
  });
  const byLead = new Map<string, { views: number; furthest: number }>();
  for (const view of views) {
    if (!view.leadId) continue;
    const seen = byLead.get(view.leadId) ?? { views: 0, furthest: 0 };
    seen.views += 1;
    seen.furthest = Math.max(seen.furthest, percentOf(view.watchedSeconds, view.durationSeconds));
    byLead.set(view.leadId, seen);
  }
  return leads.map((lead) => ({
    email: lead.email,
    firstSeenAt: lead.firstSeenAt,
    lastSeenAt: lead.lastSeenAt,
    views: byLead.get(lead.id)?.views ?? 0,
    furthestPercent: byLead.get(lead.id)?.furthest ?? 0,
    language: lead.language,
  }));
}

export async function registerShareRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/projects/:id/share", async (request) => {
    const project = await requireProject(projectId(request.params));
    return settingsOf(project, await shareOf(project));
  });

  app.patch("/api/projects/:id/share", async (request) => {
    const project = await requireProject(projectId(request.params));
    const body = patchBody.parse(request.body);
    const share = await shareOf(project);

    if (body.launchVersionId !== undefined) {
      const ready =
        project.kind === "launch" &&
        (await prisma.launchVersion.findFirst({
          where: { id: body.launchVersionId, projectId: project.id, status: "ready" },
          select: { id: true },
        }));
      if (!ready) throw new AppError("Pick a version that is ready", 400, "invalid_version");
    }

    const data: Prisma.ShareUpdateInput = {};
    if (body.startIn !== undefined) data.startIn = body.startIn;
    if (body.subtitlesWhenMuted !== undefined) data.subtitlesWhenMuted = body.subtitlesWhenMuted;
    if (body.emailGate !== undefined) data.emailGate = body.emailGate;
    if (body.launchVersionId !== undefined) data.launchVersion = { connect: { id: body.launchVersionId } };
    if (body.published !== undefined) data.published = body.published;

    if (body.published === true) {
      const films = await playable({
        projectId: project.id,
        launchVersionId: body.launchVersionId ?? share.launchVersionId,
      });
      if (!films) throw new AppError("Export the video first", 409, "nothing_to_publish");
    }

    const updated = await prisma.share.update({ where: { id: share.id }, data });
    return settingsOf(project, updated);
  });

  app.post("/api/projects/:id/share/new-link", async (request) => {
    const project = await requireProject(projectId(request.params));
    const share = await shareOf(project);
    const updated = await withNewSlug((slug) => prisma.share.update({ where: { id: share.id }, data: { slug } }));
    return settingsOf(project, updated);
  });

  app.get("/api/projects/:id/share/stats", async (request) => {
    const project = await requireProject(projectId(request.params));
    const { range } = statsQuery.parse(request.query);
    const share = await shareOf(project);
    const rows = await prisma.shareView.findMany({
      where: {
        shareId: share.id,
        ...(range === "30d" ? { startedAt: { gte: new Date(Date.now() - THIRTY_DAYS_MS) } } : {}),
      },
      select: { viewerId: true, surface: true, language: true, watchedSeconds: true, durationSeconds: true },
    });
    const views: ViewRow[] = rows.map((row) => ({ ...row, surface: row.surface === "embed" ? "embed" : "link" }));
    const hasLeads = (await prisma.shareLead.count({ where: { shareId: share.id } })) > 0;
    return { ...shareStats(views), hasLeads };
  });

  app.get("/api/projects/:id/share/leads", async (request) => {
    const project = await requireProject(projectId(request.params));
    const { page } = leadsQuery.parse(request.query);
    const share = await shareOf(project);
    const [leads, total] = await Promise.all([
      leadRows(share.id, page),
      prisma.shareLead.count({ where: { shareId: share.id } }),
    ]);
    return { leads, total, page, pageSize: PAGE_SIZE };
  });

  app.get("/api/projects/:id/share/leads.csv", async (request, reply) => {
    const project = await requireProject(projectId(request.params));
    const share = await shareOf(project);
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", contentDisposition(`${project.name}-emails.csv`));
    reply.header("cache-control", "no-store");
    return leadsCsv(await leadRows(share.id));
  });
}
