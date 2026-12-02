import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AppError,
  NotFoundError,
  firstFilmRetry,
  launchJobPayloadSchema,
  launchJobResultSchema,
  launchPageSeconds,
  launchTemplates,
  launchWordBudget,
  narrationPace,
  narrationModelId,
  nextVersionNumber,
  type Eta,
  type LaunchJobPayload,
  type LaunchVersionStatus,
} from "@veyso/core";
import { type Prisma, cancelDeadJob, jobCannotFinish, jobQueue, prisma, type Job } from "@veyso/database";
import { etaOf, typicalNow } from "../eta.js";
import { requireProject } from "./projects.js";

/**
 * A launch video's versions: the list the page shows, and the request that
 * makes the next one.
 */

/** The request a first film's retry is recorded under. */
const TRIED_AGAIN = "Tried again";

/** How a version came about, so the chat can tell a request from an event without reading its words. */
export type VersionSource = "first" | "script" | "chat" | "retry";

/**
 * Derived from what POST wrote rather than stored: a chat version's job carries
 * the message and a script edit's the script, and only this file writes "Tried
 * again" — for a retry, whose job carries neither. The payload is read first:
 * a request is whatever the customer typed, so a chat message that reads
 * exactly "Tried again" is still a chat. Anything else — v1, or a job from
 * before versions — is a first film.
 */
export function versionSource(row: { number: number; request: string }, payload: unknown): VersionSource {
  const asked = (payload ?? {}) as { message?: unknown; script?: unknown };
  const message = typeof asked.message === "string" && asked.message.trim() !== "";
  const script = typeof asked.script === "string" && asked.script.trim() !== "";
  if (row.number > 1 && message) return "chat";
  if (row.number > 1 && script) return "script";
  if (!message && !script && row.request === TRIED_AGAIN) return "retry";
  return "first";
}

/** What a failed version says when its job's own words are not fit to show. */
export const GENERIC_VERSION_ERROR = "Something went wrong while making the video.";

/** What the page needs of a version's job to say why it failed. */
type FailedJob = { status?: string | null; error?: string | null; errorCode?: string | null };

/**
 * Why a failed version could not be made, short enough for the chat.
 *
 * Only words the code wrote for customers are shown. The worker records the
 * code of an `AppError` (a `ProviderError` among them) beside its message, and
 * those messages are written to be read; any other error — the renderer, the
 * filesystem, a storage SDK — can name internal paths, so a failure without a
 * code reads as the generic line instead (the raw message stays in the
 * worker's log). Read only from a job that failed or was cancelled: a
 * completed job's `error` is a degradation note, not a reason.
 *
 * Sanitised here rather than where the worker records it: `Job.error` is
 * shared by every job type and shown as-is elsewhere, and reading it here also
 * covers jobs that failed before this change. The first line alone is kept,
 * cut to two hundred characters.
 */
export function versionError(status: string, job: FailedJob | null | undefined): string | null {
  if (status !== "failed" || !job) return null;
  if (job.status !== "failed" && job.status !== "cancelled") return null;
  if (!job.error?.trim()) return null;
  if (!job.errorCode) return GENERIC_VERSION_ERROR;
  const line = job.error.split("\n")[0].trim();
  if (!line) return GENERIC_VERSION_ERROR;
  return line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line;
}

/** One version as the page shows it. Exported for the test. */
export function toVersionView(
  row: {
    id: string;
    number: number;
    status: string;
    request: string;
    summary: string | null;
    durationSeconds: number | null;
    videoKey: string | null;
    thumbnailKey: string | null;
    createdAt: Date;
    /** The job making it, which the page and the jobs menu both count down by. */
    jobId?: string;
  },
  /** The job that made it: what it was asked, and why it failed if it did. */
  job: ({ payload: unknown; step?: string | null; progress?: number } & FailedJob) | null = null,
  /** How long it has left, worked out from its job. */
  eta: Eta | null = null,
) {
  const making = row.status === "making";
  return {
    id: row.id,
    number: row.number,
    status: row.status as LaunchVersionStatus,
    request: row.request,
    source: versionSource(row, job?.payload),
    summary: row.summary,
    error: versionError(row.status, job),
    durationSeconds: row.durationSeconds,
    videoUrl: row.videoKey ? `/assets/${row.videoKey}` : null,
    downloadUrl: row.videoKey ? `/assets/${row.videoKey}?download` : null,
    thumbnailUrl: row.thumbnailKey ? `/assets/${row.thumbnailKey}` : null,
    createdAt: row.createdAt.toISOString(),
    progress: making ? (job?.progress ?? 0) : null,
    step: making ? (job?.step ?? null) : null,
    eta: making ? eta : null,
    jobId: making ? (row.jobId ?? null) : null,
  };
}

/**
 * Marks versions whose job cannot finish as failed, so a crashed worker does
 * not block the customer from ever asking again. Returns the versions as they
 * now stand.
 */
async function settleStaleVersions<T extends { id: string; jobId: string; status: string }>(
  projectId: string,
  versions: T[],
): Promise<T[]> {
  const making = versions.filter((version) => version.status === "making");
  if (making.length === 0) return versions;

  const jobs = await prisma.job.findMany({ where: { id: { in: making.map((version) => version.jobId) } } });
  const now = Date.now();
  const stale = new Set(
    making
      .filter((version) =>
        jobCannotFinish(
          jobs.find((job) => job.id === version.jobId),
          now,
        ),
      )
      .map((version) => version.id),
  );
  if (stale.size === 0) return versions;

  for (const version of making.filter((one) => stale.has(one.id))) {
    // A worker that is somehow still alive stops at its next progress report
    // rather than finishing a version marked failed.
    // A dead one is cancelled as dead, so the worker's sweep emails its owner.
    if (!(await cancelDeadJob(version.jobId))) await jobQueue.cancel(version.jobId);
    await prisma.launchVersion.updateMany({ where: { id: version.id, status: "making" }, data: { status: "failed" } });
  }
  const settled = versions.map((version) => (stale.has(version.id) ? { ...version, status: "failed" } : version));
  // Counted again rather than read off the snapshot: a POST that made a new
  // version meanwhile has set the project `processing`, and that must stand.
  const [stillMaking, ready] = await Promise.all([
    prisma.launchVersion.count({ where: { projectId, status: "making" } }),
    prisma.launchVersion.count({ where: { projectId, status: "ready" } }),
  ]);
  if (stillMaking === 0) {
    await prisma.project.update({ where: { id: projectId }, data: { status: ready > 0 ? "completed" : "failed" } });
  }
  return settled;
}

/**
 * What a version was actually made with: its look, its directions, its length.
 *
 * Read from the job that made it. The result holds what the worker used, which
 * a chat revision may have changed from what the payload asked for; the
 * payload is the fallback for a job that recorded no result. The length is the
 * worker's own expression, so a version made from this one is the same length
 * even if its look changes.
 */
function madeWith(job: Pick<Job, "payload" | "result"> | null) {
  const payload = launchJobPayloadSchema.safeParse(job?.payload ?? {});
  const result = launchJobResultSchema.safeParse(job?.result ?? {});
  const asked = payload.success ? payload.data : null;
  const used = result.success ? result.data : null;

  const templateId = used?.templateId ?? asked?.templateId;
  const template = templateId ? launchTemplates.find((one) => one.id === templateId) : undefined;
  /**
   * A recorded null is an answer — a chat revision that dropped every
   * direction — and must not bring the source's old ones back. Only a result
   * that never recorded the field (a job from before it existed, or none at
   * all) falls back to what the payload asked for.
   */
  const recorded = used !== null && typeof job?.result === "object" && job.result !== null && "direction" in job.result;
  const direction = (recorded ? used.direction : asked?.direction)?.trim() || undefined;
  const seconds = asked?.seconds ?? template?.seconds ?? launchPageSeconds;
  return { payload: asked, templateId, direction, seconds };
}

/**
 * The job and its version in one transaction, so neither exists without
 * the other. The queue's `enqueue` cannot join a transaction, so the job
 * row is written here with the same fields it writes. The worker cannot
 * claim the job until the transaction commits, so it never finds a job
 * with no version (which it would treat as a first film). Two requests
 * racing for the same number: the second's version breaks the unique
 * (projectId, number), its transaction rolls back and its job never was.
 */
async function createVersion(
  id: string,
  number: number,
  payload: LaunchJobPayload,
  row: { request: string },
): Promise<{ versionId: string; jobId: string; number: number }> {
  try {
    const made = await prisma.$transaction(async (tx) => {
      const job = await tx.job.create({
        data: {
          projectId: id,
          type: "launch",
          payload: payload as unknown as Prisma.InputJsonValue,
          // One attempt, as for the first film: a second run repeats ten
          // minutes of work that failed for a reason re-running does not change.
          maxAttempts: 1,
        },
      });
      const version = await tx.launchVersion.create({
        data: {
          projectId: id,
          number,
          jobId: job.id,
          request: row.request,
          status: "making",
        },
      });
      await tx.project.update({ where: { id }, data: { status: "processing" } });
      return { versionId: version.id, jobId: job.id, number };
    });
    // Written in a transaction, not through enqueue: say so, so a stopped worker wakes.
    jobQueue.announce();
    return made;
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      throw new AppError("A version is already being made", 409, "already_running");
    }
    throw error;
  }
}

export async function registerLaunchVersionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/projects/:id/versions", async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const project = await requireProject(id);
    if (project.kind !== "launch") throw new NotFoundError("Launch video");

    const versions = await settleStaleVersions(
      id,
      await prisma.launchVersion.findMany({ where: { projectId: id }, orderBy: { number: "desc" } }),
    );
    const newestReady = versions.find((version) => version.status === "ready");

    /**
     * The length an edit is written for: that of the version it would be made
     * from. Before any is ready, the newest version's job, then the newest
     * launch job at all, for a project made before versions existed.
     */
    const sourceJobId = newestReady?.jobId ?? versions[0]?.jobId;
    const sourceJob = sourceJobId
      ? await prisma.job.findUnique({ where: { id: sourceJobId } })
      : await prisma.job.findFirst({ where: { projectId: id, type: "launch" }, orderBy: { createdAt: "desc" } });
    const { seconds } = madeWith(sourceJob);

    const jobs = await prisma.job.findMany({
      where: { id: { in: versions.map((version) => version.jobId) } },
      select: {
        id: true,
        type: true,
        payload: true,
        status: true,
        error: true,
        errorCode: true,
        step: true,
        progress: true,
        startedAt: true,
        updatedAt: true,
        lockedAt: true,
      },
    });
    const jobOf = new Map(jobs.map((job) => [job.id, job]));
    const typical = await typicalNow();
    const now = Date.now();
    return {
      versions: versions.map((version) => {
        const job = jobOf.get(version.jobId) ?? null;
        return toVersionView(version, job, job ? etaOf(job, typical, null, now) : null);
      }),
      script: newestReady?.script ?? "",
      scriptBudget: launchWordBudget(seconds, narrationModelId()),
      // Words a second, so a pause in the script counts against the budget.
      scriptPace: narrationPace(narrationModelId()),
      // A project whose launch job predates versions has none until that job
      // lands (the worker gives it one then); while the job can still finish,
      // it is being made, and the page shows progress rather than a failure.
      making:
        versions.some((version) => version.status === "making") ||
        (versions.length === 0 && sourceJob !== null && !jobCannotFinish(sourceJob, Date.now())),
      // A first film that failed, with nothing ever made: it can be tried again.
      canRetryFirst: firstFilmRetry(versions) !== null,
    };
  });

  app.post("/api/projects/:id/versions", async (request, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z
      .object({
        from: z.string().uuid(),
        script: z.string().trim().min(1).max(4000).optional(),
        message: z.string().trim().min(1).max(2000).optional(),
      })
      .refine((value) => !(value.script && value.message), "Send a script or a message, not both")
      .parse(request.body ?? {});

    const project = await requireProject(id);
    if (project.kind !== "launch") throw new NotFoundError("Launch video");

    const versions = await settleStaleVersions(id, await prisma.launchVersion.findMany({ where: { projectId: id } }));
    if (versions.some((version) => version.status === "making")) {
      throw new AppError("A version is already being made", 409, "already_running");
    }

    /**
     * A first film that failed, tried again. Nothing was ever finished, so
     * there is nothing to revise: the same brief is made again.
     */
    const retry = firstFilmRetry(versions);
    if (retry && retry.id === body.from) {
      if (body.script || body.message) {
        throw new AppError("A first film is tried again as it was; send no changes", 400, "invalid_request");
      }
      const failedJob = await prisma.job.findUnique({ where: { id: retry.jobId } });
      const asked = launchJobPayloadSchema.safeParse(failedJob?.payload ?? {});
      if (!asked.success) throw new AppError("This video cannot be made again", 409, "no_brief");
      const { message: _dropped, ...again } = asked.data;
      const created = await createVersion(id, nextVersionNumber(versions), launchJobPayloadSchema.parse(again), {
        request: TRIED_AGAIN,
      });
      return reply.code(202).send({ versionId: created.versionId, number: created.number, jobId: created.jobId });
    }

    // Everything else revises a finished version, with exactly one change.
    if (!body.script && !body.message) {
      throw new AppError("Send a script or a message", 400, "invalid_request");
    }
    const source = versions.find((version) => version.id === body.from && version.status === "ready");
    if (!source) throw new NotFoundError("Version");

    /**
     * Versions are cumulative: the new one starts from the look, directions
     * and length the source was actually made with, and from its script. The
     * source's own request — its message or edited script — is not carried.
     */
    const sourceJob = await prisma.job.findUnique({ where: { id: source.jobId } });
    const look = madeWith(sourceJob);
    if (!look.payload) throw new AppError("This video cannot be revised", 409, "no_brief");
    const {
      script: _script,
      message: _message,
      direction: _direction,
      baseScript: _baseScript,
      templateId: _templateId,
      seconds: _seconds,
      ...kept
    } = look.payload;
    // Checked whole before anything is written: a payload the worker would
    // refuse to read must fail here, not as a version that can never be made.
    const payload: LaunchJobPayload = launchJobPayloadSchema.parse({
      ...kept,
      ...(look.templateId ? { templateId: look.templateId } : {}),
      // Cumulative directions grow; the payload holds at most 2000 characters.
      ...(look.direction ? { direction: look.direction.slice(0, 2000) } : {}),
      seconds: look.seconds,
      ...(source.script ? { baseScript: source.script } : {}),
      ...(body.script ? { script: body.script } : {}),
      ...(body.message ? { message: body.message } : {}),
    });

    const number = nextVersionNumber(versions);
    const created = await createVersion(id, number, payload, {
      request: body.message ?? "Your script edits",
    });

    return reply.code(202).send({ versionId: created.versionId, number, jobId: created.jobId });
  });
}
