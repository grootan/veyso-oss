import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError, isSlug, nextWatched, normaliseEmail } from "@veyso/core";
import { Prisma, prisma, type Share } from "@veyso/database";
import { createRateLimit } from "../rate-limit.js";
import { playable, type Playable } from "../share-films.js";
import { signLeadToken, verifyLeadToken } from "../share-token.js";

/** One answer for every share that is not there to watch, so none can be told apart. */
export class NotAvailableError extends AppError {
  constructor() {
    super("This video isn't available", 404, "not_available");
  }
}

export async function publishedShare(slug: string): Promise<{ share: Share; playable: Playable }> {
  if (!isSlug(slug)) throw new NotAvailableError();
  const share = await prisma.share.findUnique({ where: { slug } });
  if (!share?.published) throw new NotAvailableError();
  const films = await playable(share);
  if (!films) throw new NotAvailableError();
  return { share, playable: films };
}

export function limited(check: (key: string) => boolean, request: FastifyRequest): void {
  if (check(request.ip)) throw new AppError("Too many requests — try again in a moment", 429, "rate_limited");
}

/**
 * The slug's shape is checked before the rate limit, which is cheap and gives
 * the same answer as a missing share, so a malformed path never takes a key.
 */
function slugOf(params: unknown, check: (key: string) => boolean, request: FastifyRequest): string {
  const { slug } = slugParams.parse(params);
  if (!isSlug(slug)) throw new NotAvailableError();
  limited(check, request);
  return slug;
}

/** A viewer's language is one this share plays, or nothing is stored. */
function spoken(films: Playable, language: string): string {
  if (!films.films.some((film) => film.code === language)) {
    throw new AppError("That language isn't in this video", 400, "invalid_language");
  }
  return language;
}

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

const slugParams = z.object({ slug: z.string() });
const leadBody = z.object({ email: z.string().max(400), language: z.string().max(16) });

const shareLimit = createRateLimit({ windowMs: 60_000, perWindow: 600 });
const leadLimit = createRateLimit({ windowMs: 10 * 60_000, perWindow: 10 });
const viewLimit = createRateLimit({ windowMs: 60_000, perWindow: 30 });
const progressLimit = createRateLimit({ windowMs: 60_000, perWindow: 240 });

/** A view takes no more progress this long after its last update. */
export const VIEW_CLOSES_MS = 6 * 60 * 60 * 1000;

const viewBody = z.object({
  viewerId: z.string().min(1).max(64),
  surface: z.enum(["link", "embed"]),
  language: z.string().min(1).max(16),
  leadToken: z.string().max(200).optional(),
});
const progressBody = z.object({ watchedSeconds: z.number(), language: z.string().min(1).max(16) });
const viewParams = z.object({ slug: z.string(), id: z.string().uuid() });

export async function registerPublicShareRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/public/shares/:slug", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const slug = slugOf(request.params, shareLimit, request);
    const { share, playable: films } = await publishedShare(slug);
    // A header, not the query: an address ends up in logs and history.
    const token = request.headers["x-share-token"];
    const open = !share.emailGate || verifyLeadToken(share.slug, typeof token === "string" ? token : null) !== null;
    return {
      title: films.title,
      poster: films.poster,
      durationSeconds: films.durationSeconds,
      startIn: share.startIn === "source" ? "source" : "viewer",
      subtitlesWhenMuted: share.subtitlesWhenMuted,
      emailGate: share.emailGate,
      madeWith: true,
      languages: films.films.map((film) => ({
        code: film.code,
        nativeName: film.nativeName,
        direction: film.direction,
        video: open ? film.video : null,
        cues: open ? film.cues : [],
      })),
    };
  });

  app.post("/api/public/shares/:slug/leads", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const slug = slugOf(request.params, leadLimit, request);
    const { share, playable: films } = await publishedShare(slug);
    if (!share.emailGate) throw new NotAvailableError();
    const body = leadBody.parse(request.body);
    const email = normaliseEmail(body.email);
    if (!email) throw new AppError("Enter a valid email", 400, "invalid_email");
    const language = spoken(films, body.language);
    const where = { shareId_email: { shareId: share.id, email } };
    const lead = await prisma.shareLead
      .upsert({ where, create: { shareId: share.id, email, language }, update: { lastSeenAt: new Date() } })
      .catch((error: unknown) => {
        // Two first submissions at once: the other made the row, so this one only touches it.
        if (!isUniqueViolation(error)) throw error;
        return prisma.shareLead.update({ where, data: { lastSeenAt: new Date() } });
      });
    return { token: signLeadToken(share.slug, lead.id) };
  });

  app.post("/api/public/shares/:slug/views", async (request, reply) => {
    const slug = slugOf(request.params, viewLimit, request);
    const { share, playable: films } = await publishedShare(slug);
    const body = viewBody.parse(request.body);
    const language = spoken(films, body.language);
    const leadId = verifyLeadToken(share.slug, body.leadToken ?? null);
    if (share.emailGate && !leadId) throw new AppError("Give your email to watch", 403, "gate_required");
    const view = await prisma.shareView.create({
      data: {
        shareId: share.id,
        viewerId: body.viewerId,
        surface: body.surface,
        language,
        durationSeconds: films.durationSeconds,
        leadId: share.emailGate ? leadId : null,
      },
    });
    return reply.code(201).send({ id: view.id });
  });

  app.patch("/api/public/shares/:slug/views/:id", async (request, reply) => {
    const { id } = viewParams.parse(request.params);
    const slug = slugOf(request.params, progressLimit, request);
    const { share, playable: films } = await publishedShare(slug);
    const body = progressBody.parse(request.body);
    const language = spoken(films, body.language);
    const view = await prisma.shareView.findFirst({ where: { id, shareId: share.id } });
    if (!view) throw new NotAvailableError();
    if (Date.now() - view.updatedAt.getTime() > VIEW_CLOSES_MS) return reply.code(204).send();
    await prisma.shareView.update({
      where: { id },
      data: {
        watchedSeconds: nextWatched(view.watchedSeconds, body.watchedSeconds, view.durationSeconds),
        language,
      },
    });
    return reply.code(204).send();
  });
}
