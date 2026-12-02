import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { readFile, rm, stat } from "node:fs/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { describeJobs, etaOf, projectJobEta, typicalNow, videoSecondsOf } from "../eta.js";
import { launchJobPayloadSchema, launchJobResultSchema } from "@veyso/core";
import { z } from "zod";
import {
  downloadFilename,
  ConflictError,
  NotFoundError,
  ProviderNotConfiguredError,
  ValidationError,
  actionsIngestSchema,
  allowedFontExtensions,
  allowedFontMimeTypes,
  allowedImageMimeTypes,
  fontFamilyName,
  AppError,
  maxFontUploadBytes,
  allowedVideoMimeTypes,
  limits,
  pipelineSteps,
  projectIdSchema,
  projectInputSchema,
  renderRequestSchema,
  scriptUpdateSchema,
  timelinePutSchema,
  timelineDuration,
  validateTimeline,
  voiceRequestSchema,
  voiceSwitchRecuts,
  frameCutsAvailable,
  languageByCode,
  languageFilename,
  languageKeyPrefix,
  type PipelineStep,
  type ProjectStatusResponse,
} from "@veyso/core";
import {
  Prisma,
  jobQueue,
  loadTimeline,
  prisma,
  purgeProjects,
  resolveProviderSettings,
  type Project,
} from "@veyso/database";
import { createStorage, mixAudioTracks, sanitiseFilename, tempDir } from "@veyso/media";
import {
  SCRIPT_SYSTEM_PROMPT,
  createProviders,
  providerGapMessage,
  unconfiguredProviders,
  type ContentProvider,
} from "@veyso/providers";
import { keepsForWindows } from "@veyso/timeline";
import { jsonSafe } from "../errors.js";

const storage = createStorage();

/**
 * Refuses work whose output would be invented rather than derived.
 *
 * `createProviders` substitutes a mock wherever a key is absent, silently and
 * by design, so that the pipeline can be exercised offline. The mocks are
 * convincing enough to be mistaken for real output — a missing transcription
 * key yields fluent sentences describing this application's own dashboard —
 * and nothing downstream can tell the difference afterwards. Refusing at the
 * point of enqueue is the only place the distinction is still obvious.
 *
 * Silent under `PROVIDERS=mock`, which is a deliberate request for the mocks.
 */
async function requireProviders(projectId: string, needed: readonly ContentProvider[]): Promise<void> {
  const settings = await resolveProviderSettings(projectId);
  const missing = unconfiguredProviders(createProviders(settings), settings).filter((provider) =>
    needed.includes(provider),
  );
  if (missing.length === 0) return;
  throw new ProviderNotConfiguredError(providerGapMessage(missing, settings), missing);
}

/** Shared with the worker, which fingerprints the same timeline; see `@veyso/database`. */
export { loadTimeline };

/** The id in the path is always a uuid we issued; anything else is rejected.
 *  Exported so project-scoped routes registered elsewhere answer 404 for an
 *  unknown project the same way these do, rather than each reinventing it. */
export function projectId(params: unknown): string {
  return projectIdSchema.parse(params).id;
}

/**
 * The project, or a 404 when there is no such id.
 *
 * Every route that touches a project goes through here, so a missing id
 * answers the same 404 everywhere.
 */
export async function requireProject(id: string): Promise<Project> {
  const project = await prisma.project.findUnique({ where: { id } });
  if (!project) throw new NotFoundError("Project");
  return project;
}

/**
 * A product demo language's video, rendered in the browser from the
 * language's timeline and uploaded by `render/browser` with a `language`.
 *
 * The language was made already, and this is only the file its voice,
 * subtitles and words on screen make together. So there is no render job and
 * no render output, and the project's own status and English exports are left
 * alone.
 *
 * Taken only for a ready language, and written only if the language is still
 * as it was read: one that is being made again, or moved while the bytes
 * arrived, would be given a video of what it no longer is. A refused upload
 * leaves nothing behind. The video it replaces is removed after, best effort.
 *
 * The upload says which version of the language it was rendered from
 * (`rendered`, the view's `revision`), and is refused when the language has
 * changed since — a revoice or a text edit landing during a long render would
 * otherwise be stored as current. One window is left, and accepted: a voice
 * job marks a language ready and only then removes the files its new voice
 * replaced, from the language's folder; an export stored in between can be
 * removed with them, leaving the row naming a file that is gone until it is
 * exported again.
 *
 * A ready language that is out of date (the English changed under it) may
 * still be exported: it is ready, and its files are what it is
 * until it is updated. Whatever changes what the video shows — a text edit, a
 * revoice or an update landing — clears this export, so it never outlives the
 * words or voice it was made from.
 */
async function storeLanguageExport(input: {
  request: FastifyRequest;
  project: { id: string; name: string };
  code: string;
  /** The `revision` of the language view it was rendered from; absent from an older tab, which is checked as before. */
  rendered: string | undefined;
  file: NodeJS.ReadableStream & { truncated?: boolean };
  durationSeconds: number;
  refuse: (error: unknown) => Promise<never>;
}) {
  const { request, project, code, rendered, file, durationSeconds, refuse } = input;
  const id = project.id;
  const language = languageByCode(code);
  if (!language) return refuse(new NotFoundError("Language"));
  // A launch video's languages belong to a version and are films of their own, never uploaded.
  const row = await prisma.videoLanguage.findFirst({
    where: { projectId: id, launchVersionId: null, language: language.code },
  });
  if (!row) return refuse(new NotFoundError("Language"));
  if (row.status !== "ready") {
    return refuse(new AppError("This language is not ready to export", 409, "not_ready"));
  }
  if (rendered !== undefined && rendered !== row.updatedAt.toISOString()) {
    return refuse(new AppError("This language changed while it was exported; export again", 409, "language_moved"));
  }

  const filename = languageFilename(project.name, language, "mp4");
  const dir = await tempDir();
  const scratchPath = join(dir, "language.mp4");
  try {
    await pipeline(file, createWriteStream(scratchPath));
    if (file.truncated) {
      throw new ValidationError(
        `The rendered video is larger than the ${Math.round(limits.maxUploadBytes / (1024 * 1024))}MB limit`,
      );
    }
    const stored = await storage.upload({
      filename,
      source: scratchPath,
      contentType: "video/mp4",
      prefix: languageKeyPrefix(row.id),
    });
    const asset = await prisma.videoAsset
      .create({
        data: {
          projectId: id,
          key: stored.key,
          filename,
          mimeType: "video/mp4",
          sizeBytes: BigInt(stored.sizeBytes),
          durationSeconds,
          kind: "render",
        },
      })
      .catch(async (error: unknown) => {
        // Nothing names the file yet: it goes, rather than staying an orphan.
        await storage.delete(stored.key).catch((cause: Error) => {
          request.log.warn({ err: cause, key: stored.key }, "could not delete an unrecorded language export");
        });
        throw error;
      });
    const written = await prisma.videoLanguage.updateMany({
      where: { id: row.id, status: "ready", updatedAt: row.updatedAt },
      data: { videoKey: stored.key },
    });
    if (written.count === 0) {
      // Row first, file after, so a row never names a file that is gone.
      await prisma.videoAsset.delete({ where: { id: asset.id } }).catch((error: Error) => {
        request.log.warn({ err: error, key: stored.key }, "could not remove a refused language export's row");
      });
      await storage.delete(stored.key).catch((error: Error) => {
        request.log.warn({ err: error, key: stored.key }, "could not delete a refused language export");
      });
      throw new AppError("This language changed while it was exported; export again", 409, "language_moved");
    }

    if (row.videoKey && row.videoKey !== stored.key) {
      const previous = row.videoKey;
      await prisma.videoAsset
        .deleteMany({ where: { projectId: id, key: previous } })
        .then(() => storage.delete(previous))
        .catch((error: Error) => {
          request.log.warn({ err: error, key: previous }, "could not delete a replaced language video");
        });
    }

    return {
      url: `/assets/${stored.key}`,
      downloadUrl: `/assets/${stored.key}?download`,
      filename,
      sizeBytes: stored.sizeBytes,
      durationSeconds,
      language: language.code,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function registerProjectRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/projects", async (request, reply) => {
    const input = projectInputSchema.parse(request.body);

    const project = await prisma.project.create({ data: input });
    return reply.code(201).send(jsonSafe(project));
  });

  app.get("/api/projects", async () => {
    const projects = await prisma.project.findMany({
      orderBy: { updatedAt: "desc" },
      take: 200,
      include: {
        /**
         * `render` is here for launch videos.
         *
         * A launch video is not exported from a timeline, so it has no
         * RenderJob and no RenderOutput — the file is the asset. Without this
         * the card below could never find it, `downloadUrl` would always be
         * null, and clicking a finished launch video would quietly go to its
         * overview instead of downloading. It costs the other projects
         * nothing: both lookups below are `find` by kind.
         */
        assets: { where: { kind: { in: ["source", "thumbnail", "render"] } } },
        renders: { orderBy: { createdAt: "desc" }, take: 1, include: { output: true } },
        // A launch video's film is its newest finished version. Empty for any
        // other project, and for a launch video made before versions existed.
        launchVersions: { where: { status: "ready" }, orderBy: { number: "desc" }, take: 1 },
      },
    });

    return jsonSafe(
      projects.map((project) => {
        const source = project.assets.find((asset) => asset.kind === "source");
        const thumbnail = project.assets.find((asset) => asset.kind === "thumbnail");
        /**
         * A launch video has no render job behind it.
         *
         * It is not exported from a timeline — a model wrote a page and the
         * renderer sampled it straight to a file — so `hasOutput`, which asks
         * whether a RenderOutput exists, is false for one no matter how
         * finished it is. The file is the asset itself.
         */
        /**
         * The newest finished version, when the launch video has versions.
         *
         * Its keys rather than the first `render` asset: a project holds one
         * per version kept, and "the first" is whichever the database returns.
         * A launch video from before versions has none and reads its assets.
         */
        const version = project.kind === "launch" ? project.launchVersions[0] : undefined;
        const launchFile = version
          ? version.videoKey
            ? { key: version.videoKey, durationSeconds: version.durationSeconds }
            : undefined
          : project.kind === "launch"
            ? project.assets.find((asset) => asset.kind === "render")
            : undefined;
        const thumbnailKey = version ? version.thumbnailKey : thumbnail?.key;
        // `?download`, like every other download URL here: the attribute alone
        // does nothing once storage redirects to another host.
        return {
          id: project.id,
          name: project.name,
          kind: project.kind,
          status: project.status,
          downloadUrl: launchFile ? `/assets/${launchFile.key}?download` : null,
          // The same file to play, for a card that has no thumbnail to show.
          videoUrl: launchFile ? `/assets/${launchFile.key}` : null,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          // A launch video has no source recording; its length is the film's.
          durationSeconds: source?.durationSeconds ?? launchFile?.durationSeconds ?? null,
          thumbnailUrl: thumbnailKey ? `/assets/${thumbnailKey}` : null,
          hasOutput: Boolean(project.renders[0]?.output),
        };
      }),
    );
  });

  app.get("/api/projects/:id", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const project = await prisma.project.findUnique({
      where: { id },
      include: {
        assets: true,
        transcript: { select: { id: true, provider: true, language: true } },
        scripts: { where: { isCurrent: true }, take: 1, select: { id: true, version: true, provider: true } },
        timeline: { select: { version: true, updatedAt: true } },
        renders: { orderBy: { createdAt: "desc" }, take: 5, include: { output: true, job: true } },
        // Only for a launch video, and only the last one: what it was made
        // from lives on the job that made it.
        jobs: { where: { type: "launch" }, orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    if (!project) throw new NotFoundError("Project");

    /**
     * What a launch video was made from, in a form worth showing somebody.
     *
     * Derived rather than handed over whole, for two reasons. The payload
     * carries the logo inline as a data URI — up to a quarter of a megabyte of
     * base64 that every load of this page would pay for and nothing on it
     * would render. And a job payload is an internal shape; a screen that
     * edits one should be editing named fields, not whatever the queue happens
     * to store this release.
     */
    // The frame scores are a second-by-second record of a whole recording, and
    // this route is polled. The editor needs one answer from them — whether a
    // voice switch can change the cut — so that is what it gets.
    const { jobs, frameJudgement, ...rest } = project;
    const frameCuts = frameCutsAvailable(frameJudgement);
    const latest = jobs[0];
    const brief = launchJobPayloadSchema.safeParse(latest?.payload ?? {});
    // What the last run made. Absent on a run from before this was recorded,
    // which is why every field below has somewhere to fall back to.
    const made = launchJobResultSchema.safeParse(latest?.result ?? {});
    const narration = made.success ? made.data.narration : null;
    const launch =
      project.kind === "launch" && brief.success
        ? {
            templateId: brief.data.templateId ?? null,
            name: brief.data.name,
            website: brief.data.website,
            // The words the film was written from — the page, stripped, or the
            // sentence somebody typed. The one input worth correcting.
            about: brief.data.pageText,
            logo: brief.data.logo.kind,
            /**
             * The voice-over, to read and to edit.
             *
             * The prompts are not here: they run to tens of kilobytes and this
             * route is polled every two seconds while a film is being made.
             * They have their own route, asked for when somebody opens them.
             */
            script: narration?.script ?? null,
            scriptEdited: narration?.edited ?? false,
            scriptBudget: narration?.budget ?? null,
            silentBecause: made.success ? made.data.silentBecause : null,
            /**
             * How the most recent attempt ended.
             *
             * A remake that fails leaves the previous film in place, so the
             * project's own status cannot say both things at once — "failed"
             * above a video that plays reads as a contradiction unless the page
             * can say it was the newest attempt that failed, and why.
             */
            lastAttempt: latest ? { status: latest.status, error: latest.error } : null,
          }
        : null;

    return jsonSafe({ ...rest, frameCuts, launch });
  });

  /**
   * The prompts Claude was given for a launch video's most recent run.
   *
   * Its own route because of size: the page prompt alone carries up to 4,000
   * characters of somebody's landing page, and the project route is polled.
   * Each entry is null when that call did not happen — a film whose page
   * landed never asked for the fallback brief, and an edited script was never
   * written by the model.
   */
  app.get("/api/projects/:id/launch/prompts", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const job = await prisma.job.findFirst({
      where: { projectId: id, type: "launch" },
      orderBy: { createdAt: "desc" },
      select: { result: true },
    });
    if (!job) throw new NotFoundError("Launch video");
    const made = launchJobResultSchema.safeParse(job.result ?? {});
    return made.success ? made.data.prompts : { narration: null, page: null, brief: null };
  });

  /**
   * Deletes a project and everything it owns.
   *
   * The database rows cascade, but the media does not — a project holds the
   * recording, extracted audio, narration clips and every render, which is tens
   * of megabytes each. Leaving those behind would quietly fill the disk with
   * files nothing references any more.
   *
   * Rows go first. If a file delete then fails we are left with orphaned bytes,
   * which is wasteful but harmless; the other order would leave rows pointing at
   * media that no longer exists, which is the "Asset not found" failure.
   */
  /**
   * What the project has cost, and what makes it up.
   *
   * Grouped by provider and kind rather than returned raw: the interesting
   * question is "what did the voice cost me", not "what did line four cost".
   */
  app.get("/api/projects/:id/cost", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);

    const rows = await prisma.usageEvent.groupBy({
      by: ["provider", "kind", "unit"],
      _sum: { costUsd: true, quantity: true, inputTokens: true, outputTokens: true },
      where: { projectId: id },
    });

    const items = rows.map((row) => ({
      provider: row.provider,
      kind: row.kind,
      unit: row.unit,
      quantity: row._sum.quantity ?? 0,
      inputTokens: row._sum.inputTokens ?? 0,
      outputTokens: row._sum.outputTokens ?? 0,
      costUsd: row._sum.costUsd ?? 0,
    }));

    return { totalUsd: items.reduce((total, item) => total + item.costUsd, 0), items };
  });

  /**
   * Every asset this project holds, as a URL the browser can fetch directly.
   *
   * For client-side rendering, and it exists because of one rule: a
   * preflighted CORS request may not follow a cross-origin redirect. The
   * media reader fetches with `Range` headers, which are not CORS-safelisted,
   * so every fetch is preflighted — and `/assets/<key>` on object storage
   * answers with a 302 to a presigned bucket URL. The browser refuses it and
   * blames CORS, which sends you to the bucket rules. They are fine.
   *
   * Handing over the signed URL itself removes the redirect: the request is
   * cross-origin from the start and preflights against the bucket, which
   * allows it. On local storage `getUrl` returns our own path and nothing
   * changes.
   *
   * Signed for the same window as any other asset URL, so a render that
   * outlives it fails on a later chunk rather than serving stale media.
   */
  app.get("/api/projects/:id/asset-urls", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);

    const assets = await prisma.videoAsset.findMany({
      where: { projectId: id },
      select: { key: true },
    });

    const urls: Record<string, string> = {};
    for (const asset of assets) {
      urls[asset.key] = await storage.getUrl(asset.key);
    }

    return { urls, expiresInSeconds: Number(process.env.S3_URL_TTL_SECONDS ?? 3600) };
  });

  /**
   * Edits the project's own settings: its title, and the script model when this
   * one project should differ from the global default.
   *
   * `scriptModel: ""` clears the override and returns the project to whatever
   * the settings page says, which is a different thing from omitting the field.
   */
  app.patch("/api/projects/:id", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const body = z
      .object({
        name: z.string().trim().min(1).max(120).optional(),
        /** Empty string forgets the setting rather than storing a blank. */
        tone: z
          .string()
          .trim()
          .max(120)
          .transform((value) => (value === "" ? null : value))
          .optional(),
        audience: z
          .string()
          .trim()
          .max(120)
          .transform((value) => (value === "" ? null : value))
          .optional(),
        /** An id from `videoPurposes`; empty forgets it and falls back to none. */
        purpose: z
          .string()
          .trim()
          .max(40)
          .transform((value) => (value === "" ? null : value))
          .optional(),
        scriptModel: z
          .string()
          .trim()
          .max(100)
          .transform((value) => (value === "" ? null : value))
          .optional(),
      })
      .parse(request.body);

    const data: Prisma.ProjectUpdateInput = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.tone !== undefined) data.tone = body.tone;
    if (body.audience !== undefined) data.audience = body.audience;
    if (body.purpose !== undefined) data.purpose = body.purpose;
    if (body.scriptModel !== undefined) data.scriptModel = body.scriptModel;

    const project = await prisma.project.update({ where: { id }, data });
    // Not sent back, as the project route does not send it: see there.
    return jsonSafe({ ...project, frameJudgement: undefined });
  });

  app.delete("/api/projects/:id", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);

    // One purge for every deletion rather than repeated here. This route
    // used to collect `videoAsset` keys only, so every rendered MP4 it deleted
    // stayed in the bucket — the kind of wrong that costs money quietly and
    // shows up nowhere.
    const result = await purgeProjects({ id }, (key, error) =>
      request.log.warn({ key, err: error }, "could not delete asset"),
    );

    request.log.info({ projectId: id, ...result }, "project deleted");
    // Same shape as before, counted from the shared purge. `assetsTotal` now
    // includes render outputs, so the two numbers can differ from what this
    // route used to report for an identical project — the old total simply
    // did not know about the files it was leaving behind.
    return reply.code(200).send({
      deleted: true,
      assetsRemoved: result.objects,
      assetsTotal: result.objects + result.objectsFailed,
    });
  });

  // Upload -------------------------------------------------------------------
  app.post("/api/projects/:id/upload", async (request, reply) => {
    const id = projectId(request.params);
    const project = await requireProject(id);

    /**
     * Whether the models run on this upload.
     *
     * Off, the recording becomes a watchable video — title card, footage, end
     * card, its own audio — with no provider involved at all. That is why the
     * gate below is conditional now: it used to refuse the bytes before an
     * unconfigured install could upload anything, and there is no longer any
     * reason it should.
     */
    const narrate = String((request.query as { narrate?: string }).narrate ?? "1") !== "0";

    // Before the bytes, not after. Uploading a long recording and only then
    // being told the pipeline would invent its narration wastes the upload and
    // reads as the upload having failed.
    if (narrate) await requireProviders(id, ["transcription", "script", "voice"]);

    const file = await request.file();
    if (!file) throw new ValidationError("A video file is required");

    if (!(allowedVideoMimeTypes as readonly string[]).includes(file.mimetype)) {
      throw new ValidationError(
        `Unsupported file type "${file.mimetype}". Accepted types: ${allowedVideoMimeTypes.join(", ")}`,
      );
    }

    // Stream to a scratch file first: the multipart parser only reports that the
    // stream was truncated after it has run, so the size limit cannot be
    // enforced before the bytes are consumed.
    const scratch = await tempDir();
    const safeName = sanitiseFilename(file.filename || "recording.mp4");
    const scratchPath = join(scratch, safeName);

    try {
      await pipeline(file.file, createWriteStream(scratchPath));

      if (file.file.truncated) {
        throw new ValidationError(`File is larger than the ${limits.maxUploadBytes / (1024 * 1024)}MB limit`);
      }

      const uploaded = await storage.upload({
        filename: safeName,
        source: scratchPath,
        contentType: file.mimetype,
        prefix: "source",
      });

      // Replacing the recording invalidates everything derived from it.
      await prisma.$transaction(async (tx) => {
        await tx.videoAsset.deleteMany({ where: { projectId: id, kind: { in: ["source", "original"] } } });
        await tx.videoAsset.create({
          data: {
            projectId: id,
            key: uploaded.key,
            filename: safeName,
            mimeType: file.mimetype,
            sizeBytes: BigInt(uploaded.sizeBytes),
            kind: "source",
          },
        });
        // Including the cached description of what was on screen, and the cut
        // plan. Both describe the file that has just been replaced; keeping
        // them would narrate the new recording from the old one's contents,
        // which is worse than having neither.
        await tx.project.update({
          where: { id },
          data: {
            status: "uploaded",
            videoAnalysis: Prisma.DbNull,
            frameJudgement: Prisma.DbNull,
            cutPlan: Prisma.DbNull,
          },
        });
      });

      const job = await jobQueue.enqueue({
        projectId: id,
        type: "process",
        payload: { narrate } as Prisma.InputJsonValue,
      });

      return reply.code(202).send({ status: "processing", jobId: job.id, filename: safeName, project: project.name });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  /**
   * Runs the pipeline again on a recording that is already here.
   *
   * The only way to start processing used to be to upload, which made a failed
   * project a dead end: the recording was stored, the row said "failed", and
   * the only way forward was to record and upload the whole thing a second
   * time. The message the length gate shows says the opposite in as many words
   * — "the recording is saved, so you will not have to make it again" — and
   * there was nothing behind it.
   *
   * It answers every kind of failure, not only the paid one. A provider that
   * timed out, a transcription that fell over, a worker that died mid-job: all
   * of them leave a project whose file is fine and whose pipeline is not, and
   * all of them were equally stuck.
   */
  app.post("/api/projects/:id/process", async (request, reply) => {
    const id = projectId(request.params);
    const project = await requireProject(id);

    const narrate = String((request.query as { narrate?: string }).narrate ?? "1") !== "0";

    // Nothing to run on. A project with no source is one whose upload never
    // finished, and the way out of that is the upload, not this.
    const source = await prisma.videoAsset.findFirst({
      where: { projectId: id, kind: "source" },
      select: { id: true },
    });
    if (!source) {
      throw new AppError("This project has no recording to process yet", 409, "no_source");
    }

    // A second job for work already under way would race the first, and both
    // would write the same rows. `queued` counts as under way: it has not
    // started, but it will.
    const running = await prisma.job.count({
      where: { projectId: id, type: "process", status: { in: ["queued", "processing"] } },
    });
    if (running > 0) {
      throw new AppError("This project is already being processed", 409, "already_processing");
    }

    if (narrate) await requireProviders(id, ["transcription", "script", "voice"]);

    const job = await jobQueue.enqueue({
      projectId: id,
      type: "process",
      payload: { narrate } as Prisma.InputJsonValue,
    });

    // Back to `uploaded`, which is where the pipeline expects to begin. Left as
    // `failed` the screen would go on showing the failure underneath a job that
    // had already started working.
    await prisma.project.update({ where: { id }, data: { status: "uploaded" } });

    request.log.info({ projectId: id, jobId: job.id, narrate }, "processing restarted");
    return reply.code(202).send({ status: "processing", jobId: job.id, project: project.name });
  });

  // Card fonts ----------------------------------------------------------------
  /**
   * A font file for this project's cards.
   *
   * The bundled library needs no route: those faces ship with the application.
   * This is for a face the application does not have — a brand font someone
   * holds a licence for — which has to travel with the project because the
   * renderer is handed a timeline and nothing else.
   *
   * The extension is checked as well as the mime type. Browsers disagree about
   * what a woff2 is and several send `application/octet-stream`, so trusting the
   * mime type alone would either reject real fonts or accept anything at all.
   */
  app.post("/api/projects/:id/fonts", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);

    const file = await request.file();
    if (!file) throw new ValidationError("A font file is required");

    const safeName = sanitiseFilename(file.filename || "font.woff2");
    const extension = safeName.slice(safeName.lastIndexOf(".")).toLowerCase();
    if (!(allowedFontExtensions as readonly string[]).includes(extension)) {
      throw new ValidationError(
        `Unsupported font file "${safeName}". Accepted types: ${allowedFontExtensions.join(", ")}`,
      );
    }
    if (!(allowedFontMimeTypes as readonly string[]).includes(file.mimetype)) {
      throw new ValidationError(`Unsupported file type "${file.mimetype}" for a font`);
    }

    const scratch = await tempDir();
    const scratchPath = join(scratch, safeName);

    try {
      await pipeline(file.file, createWriteStream(scratchPath));

      const { size } = await stat(scratchPath);
      if (file.file.truncated || size > maxFontUploadBytes) {
        throw new ValidationError(`Font is larger than the ${maxFontUploadBytes / (1024 * 1024)}MB limit`);
      }

      const uploaded = await storage.upload({
        filename: safeName,
        source: scratchPath,
        contentType: file.mimetype,
        prefix: "font",
      });

      await prisma.videoAsset.create({
        data: {
          projectId: id,
          key: uploaded.key,
          filename: safeName,
          mimeType: file.mimetype,
          sizeBytes: BigInt(uploaded.sizeBytes),
          kind: "font",
        },
      });

      return reply.code(201).send({
        key: uploaded.key,
        family: fontFamilyName(safeName),
        filename: safeName,
        url: `/assets/${uploaded.key}`,
      });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  // Card images ---------------------------------------------------------------
  /**
   * A still for a HEAD or END card.
   *
   * Deliberately not the upload route above. That one replaces the recording,
   * which means discarding everything derived from it and re-running the
   * pipeline; a card image derives nothing and invalidates nothing. All this
   * route owes the caller is a key the timeline can point at.
   */
  app.post("/api/projects/:id/images", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);

    const file = await request.file();
    if (!file) throw new ValidationError("An image file is required");

    if (!(allowedImageMimeTypes as readonly string[]).includes(file.mimetype)) {
      throw new ValidationError(
        `Unsupported file type "${file.mimetype}". Accepted types: ${allowedImageMimeTypes.join(", ")}`,
      );
    }

    const scratch = await tempDir();
    const safeName = sanitiseFilename(file.filename || "image.png");
    const scratchPath = join(scratch, safeName);

    try {
      await pipeline(file.file, createWriteStream(scratchPath));

      // The multipart limit is sized for a recording, so it lets a huge still
      // through. Check the bytes we actually received against the image limit.
      const { size } = await stat(scratchPath);
      if (file.file.truncated || size > limits.maxImageUploadBytes) {
        throw new ValidationError(`Image is larger than the ${limits.maxImageUploadBytes / (1024 * 1024)}MB limit`);
      }

      const uploaded = await storage.upload({
        filename: safeName,
        source: scratchPath,
        contentType: file.mimetype,
        prefix: "image",
      });

      await prisma.videoAsset.create({
        data: {
          projectId: id,
          key: uploaded.key,
          filename: safeName,
          mimeType: file.mimetype,
          sizeBytes: BigInt(uploaded.sizeBytes),
          kind: "image",
        },
      });

      return reply.code(201).send({ key: uploaded.key, filename: safeName, url: `/assets/${uploaded.key}` });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  // Status -------------------------------------------------------------------
  app.get("/api/projects/:id/status", async (request) => {
    const id = projectId(request.params);
    const project = await requireProject(id);

    const [job, transcript, script, actionCount, voiceCount, timeline] = await Promise.all([
      prisma.job.findFirst({
        where: { projectId: id, type: { in: ["process", "voice"] } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.transcript.findUnique({ where: { projectId: id }, select: { id: true } }),
      prisma.script.findFirst({ where: { projectId: id, isCurrent: true }, select: { id: true } }),
      prisma.action.count({ where: { projectId: id } }),
      prisma.voiceAsset.count({ where: { projectId: id } }),
      prisma.timeline.findUnique({ where: { projectId: id }, select: { id: true } }),
    ]);

    const sourceExists = (await prisma.videoAsset.count({ where: { projectId: id, kind: "source" } })) > 0;
    const audioExists = (await prisma.videoAsset.count({ where: { projectId: id, kind: "audio" } })) > 0;

    // Derived from what actually exists, so a refresh mid-pipeline shows the
    // truth rather than a remembered animation.
    const completed: PipelineStep[] = [];
    if (sourceExists) completed.push("uploaded");
    if (audioExists) completed.push("audio-extracted");
    if (transcript) completed.push("transcribed");
    if (script) completed.push("script-generated");
    if (actionCount > 0) completed.push("actions-detected");
    if (voiceCount > 0) completed.push("voice-generated");
    if (timeline) completed.push("timeline-built");
    if (project.status === "ready" || project.status === "completed") completed.push("ready");

    const processJob = job?.type === "process" ? job : null;
    const eta = processJob ? await projectJobEta(processJob, id) : null;

    const response: ProjectStatusResponse = {
      id: project.id,
      status: project.status,
      step: (job?.step as PipelineStep | null) ?? null,
      progress: job?.progress ?? completed.length / pipelineSteps.length,
      error: job?.error ?? null,
      errorCode: job?.errorCode ?? null,
      completedSteps: completed,
      eta,
      jobId: processJob?.id ?? null,
    };
    return response;
  });

  // Transcript and script ----------------------------------------------------
  app.get("/api/projects/:id/transcript", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const transcript = await prisma.transcript.findUnique({
      where: { projectId: id },
      include: { segments: { orderBy: { index: "asc" } } },
    });
    if (!transcript) throw new NotFoundError("Transcript");
    return jsonSafe(transcript);
  });

  app.get("/api/projects/:id/script", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const script = await prisma.script.findFirst({
      where: { projectId: id, isCurrent: true },
      include: { scenes: { orderBy: { index: "asc" } } },
    });
    if (!script) throw new NotFoundError("Script");
    return jsonSafe(script);
  });

  app.patch("/api/projects/:id/script", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const input = scriptUpdateSchema.parse(request.body);

    const script = await prisma.script.findFirst({
      where: { projectId: id, isCurrent: true },
      include: { scenes: true },
    });
    if (!script) throw new NotFoundError("Script");

    const known = new Set(script.scenes.map((scene) => scene.id));
    for (const scene of input.scenes) {
      if (!known.has(scene.id)) throw new ValidationError(`Scene ${scene.id} does not belong to this project`);
    }

    await prisma.$transaction(
      input.scenes.map((scene) =>
        prisma.scene.update({
          where: { id: scene.id },
          // `pauseBefore` only when it was sent: a caller editing words alone
          // must not silently reset a pause it never mentioned.
          data: {
            script: scene.script,
            ...(scene.pauseBefore === undefined ? {} : { pauseBefore: scene.pauseBefore }),
          },
        }),
      ),
    );

    // Voice regeneration is a background job, and only the scenes whose text
    // changed will actually hit the provider.
    //
    // Scoped to the body: this route edits body script lines, so re-voicing the
    // HEAD and END cards here would re-bill narration the request never
    // touched. The cards are voiced from their own panes.
    const job = input.regenerateVoice
      ? await jobQueue.enqueue({
          projectId: id,
          type: "voice",
          payload: { sections: ["body"] } as Prisma.InputJsonValue,
        })
      : null;

    return { saved: true, jobId: job?.id ?? null };
  });

  /**
   * Voices the configured account can pick from.
   *
   * Proxied rather than called from the browser because the provider key is
   * server-side only; nothing here returns or logs it.
   */
  app.get("/api/projects/:id/voices", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const provider = createProviders(await resolveProviderSettings(id)).voice;
    if (!provider.listVoices) return { provider: provider.name, voices: [] };
    return { provider: provider.name, voices: await provider.listVoices() };
  });

  /**
   * Asks for a preview proxy at a given width, if the project has not got one.
   *
   * Preview-only: nothing here touches the master or the timeline, so switching
   * quality never changes what gets rendered.
   */
  app.post("/api/projects/:id/proxy", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);
    const { width } = z.object({ width: z.number().int().min(320).max(3840) }).parse(request.body ?? {});

    const existing = await prisma.videoAsset.findFirst({ where: { projectId: id, kind: "proxy", width } });
    if (existing) return { status: "ready", key: existing.key, jobId: null };

    // Refused here rather than failed in the worker. With no recording the job
    // can only fail, and a failed job marks its project failed — a launch video,
    // which has no recording, was finished one moment and "Failed" the next.
    const source = await prisma.videoAsset.count({ where: { projectId: id, kind: "source" } });
    if (source === 0) throw new AppError("This project has no recording to preview", 409, "no_recording");

    const job = await jobQueue.enqueue({
      projectId: id,
      type: "proxy",
      payload: { width } as Prisma.InputJsonValue,
    });
    return reply.code(202).send({ status: "queued", key: null, jobId: job.id });
  });

  /**
   * Turns auto-cut on or off. Both directions rebuild, because both change
   * which file the timeline points at.
   */
  /**
   * Re-runs the visual analysis alone.
   *
   * Offered on a failed run, because the model chain can legitimately come back
   * empty when every model is busy and nothing else offers to try again. Not a
   * rewrite: a rewrite would also replace the script, which is not what this
   * asks for.
   */
  app.post("/api/projects/:id/analyse", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);

    const job = await jobQueue.enqueue({ projectId: id, type: "vision" });
    return reply.code(202).send({ status: "queued", jobId: job.id });
  });

  app.post("/api/projects/:id/autocut", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);
    const { enabled, voiceOn, realign } = z
      .object({ enabled: z.boolean(), voiceOn: z.boolean().optional(), realign: z.boolean().optional() })
      .parse(request.body ?? {});

    // A voice switch only changes anything for a project that is cut and can be
    // cut from frames. With frames switched off — even on a project scored
    // while they were on — the cut follows the transcript either way, and
    // queueing a re-plan would spend a model call to arrive at the same cut.
    if (voiceOn !== undefined) {
      const current = await prisma.project.findUnique({
        where: { id },
        select: { cutPlan: true, frameJudgement: true },
      });
      if (!current || !voiceSwitchRecuts(current)) return reply.code(200).send({ status: "unchanged" });
    }

    const source = await prisma.videoAsset.findFirst({
      where: { projectId: id, kind: "source" },
      select: { id: true },
    });
    if (!source) throw new ValidationError("There is no recording to cut yet");

    const job = await jobQueue.enqueue({
      projectId: id,
      type: "autocut",
      payload: { enabled, voiceOn, realign } as Prisma.InputJsonValue,
    });
    return reply.code(202).send({ status: "queued", jobId: job.id });
  });

  /**
   * One job's progress, by id.
   *
   * The project's own status cannot answer this. It is a property of the
   * project rather than of the work — several job types never move it off
   * `ready` — so a client that polls it to find out whether the thing it just
   * started has finished gets told "yes" immediately, before the worker has
   * even picked the job up. Waiting on the job itself removes the race.
   *
   * `note` carries a message from a job that completed without doing what was
   * asked: auto-cut on an already-tight recording succeeds and changes nothing,
   * and the user needs to be told that rather than watching a control silently
   * return to where it was.
   */
  /**
   * Everything currently running, across every project.
   *
   * The shell polls this so the bar can say what is happening. Without it the
   * only sign that a rebuild is under way is that the page you are looking at
   * is quietly out of date, which is indistinguishable from nothing happening —
   * and the fix people find is refreshing the whole page.
   *
   * `settledAt` is the important half: it changes whenever a job finishes, and
   * that is what tells a screen its data is stale without every screen having to
   * track jobs of its own.
   */
  app.get("/api/jobs/active", async () => {
    const running = await prisma.job.findMany({
      where: {
        status: { in: ["queued", "processing"] },
        /**
         * Work somebody is waiting for, which is not all work.
         *
         * `thumbnail` refreshes a tile on the dashboard after an edit. It is
         * cosmetic, it runs on every timeline save, and nobody is waiting for
         * it — but it went into this feed like anything else, so the nav bar
         * grew a pulsing chip reading "thumbnail" every time somebody typed in
         * the editor. The bar exists to answer "did the thing I pressed do
         * anything", and this is not that.
         */
        type: { notIn: ["thumbnail"] },
      },
      orderBy: { createdAt: "asc" },
      take: 20,
      select: {
        id: true,
        projectId: true,
        type: true,
        status: true,
        step: true,
        progress: true,
        startedAt: true,
        updatedAt: true,
        lockedAt: true,
        payload: true,
        project: { select: { name: true } },
      },
    });
    const [typical, lengths, labels] = await Promise.all([
      typicalNow(),
      videoSecondsOf([...new Set(running.map((job) => job.projectId))]),
      describeJobs(running),
    ]);
    const now = Date.now();

    // The most recent finish, whatever it was. A timestamp rather than a list:
    // a screen only needs to know that something settled since it last looked.
    const settled = await prisma.job.findFirst({
      where: { status: { in: ["completed", "failed"] } },
      orderBy: { updatedAt: "desc" },
      select: { updatedAt: true, status: true, type: true, projectId: true },
    });

    return jsonSafe({
      active: running.map((job) => ({
        id: job.id,
        projectId: job.projectId,
        projectName: job.project?.name ?? null,
        type: job.type,
        status: job.status,
        step: job.step,
        progress: job.progress,
        label: labels.get(job.id) ?? null,
        eta: etaOf(job, typical, lengths.get(job.projectId) ?? null, now),
      })),
      settledAt: settled?.updatedAt ?? null,
      settledType: settled?.type ?? null,
      settledStatus: settled?.status ?? null,
      settledProjectId: settled?.projectId ?? null,
    });
  });

  app.get("/api/projects/:id/jobs/:jobId", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const { jobId } = z.object({ jobId: z.string().uuid() }).parse(request.params);

    const job = await prisma.job.findFirst({
      where: { id: jobId, projectId: id },
      select: { id: true, type: true, status: true, step: true, progress: true, error: true, errorCode: true },
    });
    if (!job) throw new NotFoundError("Job");

    const finished = job.status === "completed" || job.status === "failed";
    return {
      id: job.id,
      type: job.type,
      status: job.status,
      step: job.step,
      progress: job.progress,
      // The same column holds both, so which one it is depends on the outcome.
      note: job.status === "completed" ? job.error : null,
      error: job.status === "failed" ? job.error : null,
      errorCode: job.status === "failed" ? job.errorCode : null,
      finished,
    };
  });

  /**
   * The narration prompt: the built-in one, and this project's edit of it.
   *
   * The default is sent rather than baked into the client so the two cannot
   * drift — the text shown in the editor is the text the model is given.
   */
  app.get("/api/projects/:id/script/prompt", async (request) => {
    const id = projectId(request.params);
    const project = await requireProject(id);
    return {
      default: SCRIPT_SYSTEM_PROMPT,
      custom: project.scriptPrompt,
      using: project.scriptPrompt ?? SCRIPT_SYSTEM_PROMPT,
    };
  });

  /**
   * Rewrites the narration from the transcript, without re-uploading anything.
   *
   * `prompt` replaces the built-in one and is remembered for next time; an
   * empty string forgets it. `voice` and `tighten` queue the follow-on work,
   * which the script job enqueues once it has actually produced a script.
   */
  app.post("/api/projects/:id/script/regenerate", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);

    const input = z
      .object({
        prompt: z
          .string()
          .trim()
          .max(8000)
          .transform((value) => (value === "" ? null : value))
          .optional(),
        voice: z.boolean().optional(),
        tighten: z.boolean().optional(),
        voiceId: z.string().trim().max(120).optional(),
      })
      .parse(request.body ?? {});

    const transcript = await prisma.transcript.findUnique({ where: { projectId: id }, select: { id: true } });
    if (!transcript) throw new ValidationError("This project has no transcript to rewrite from");

    // Checked before the prompt is stored, so a refused rewrite does not
    // quietly change the prompt this project will use next time.
    await requireProviders(id, input.voice ? ["script", "voice"] : ["script"]);

    if (input.prompt !== undefined) {
      await prisma.project.update({ where: { id }, data: { scriptPrompt: input.prompt } });
    }

    // Tightening enqueues the cut, not the rewrite. Auto-cut queues its own
    // rewrite afterwards, against the transcript that survived — so the words
    // are written for the video that remains.
    //
    // The other order generated the script twice: once here from the whole
    // recording, and once more when the cut it queued queued a rewrite back.
    // The first was wasted, billed, and showed as a second AI script run.
    const job = input.tighten
      ? await jobQueue.enqueue({
          projectId: id,
          type: "autocut",
          payload: { enabled: true, voice: input.voice ?? false, voiceId: input.voiceId } as Prisma.InputJsonValue,
        })
      : await jobQueue.enqueue({
          projectId: id,
          type: "script",
          payload: { voice: input.voice ?? false, voiceId: input.voiceId } as Prisma.InputJsonValue,
        });
    return reply.code(202).send({ status: "queued", jobId: job.id });
  });

  /**
   * The cut, as something a person can review.
   *
   * A narration-fitted cut is a series of judgements — for each scene, which
   * few seconds of it the line is describing — and every one of them can be
   * wrong in a way only somebody watching can see. The plan carries the windows
   * and the reasoning beside the ranges, so this is a read of the project
   * rather than a second source of truth.
   */
  app.get("/api/projects/:id/cut", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const project = await prisma.project.findUnique({
      where: { id },
      include: { assets: { where: { kind: { in: ["source", "filmstrip"] } } } },
    });
    if (!project) throw new NotFoundError("Project");

    const plan = (project.cutPlan ?? null) as null | {
      keeps?: { start: number; end: number }[];
      keptSeconds?: number;
      removedSeconds?: number;
      decidedBy?: string;
      windows?: unknown[];
    };
    const source = project.assets.find((asset) => asset.kind === "source");
    const filmstrip = project.assets.find((asset) => asset.kind === "filmstrip");

    return jsonSafe({
      durationSeconds: source?.durationSeconds ?? 0,
      decidedBy: plan?.decidedBy ?? null,
      keptSeconds: plan?.keptSeconds ?? null,
      removedSeconds: plan?.removedSeconds ?? null,
      windows: plan?.windows ?? [],
      // The strip the editor already draws with; the review rows index into the
      // same sheet rather than extracting frames of their own.
      filmstrip: filmstrip ? { key: filmstrip.key, width: filmstrip.width, height: filmstrip.height } : null,
    });
  });

  /**
   * Finalises a reviewed cut.
   *
   * The windows are sent back whole rather than as a patch: the reviewer may
   * have moved several, and a partial update would leave the stored plan half
   * from the model and half from the person, with no way to tell which.
   */
  app.put("/api/projects/:id/cut", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);

    const input = z
      .object({
        windows: z
          .array(
            z.object({
              sceneId: z.string().min(1).max(64),
              start: z.number().nonnegative(),
              end: z.number().nonnegative(),
              // Null as well as absent: a caller round-tripping this payload
              // reads an unpinned window back as null, and refusing its own
              // output is a rude thing for an endpoint to do.
              pinned: z
                .boolean()
                .nullish()
                .transform((value) => value ?? undefined),
            }),
          )
          .min(1)
          .max(limits.maxScenes),
      })
      .parse(request.body ?? {});

    const backwards = input.windows.find((window) => window.end <= window.start);
    if (backwards) throw new ValidationError(`Window for ${backwards.sceneId} ends before it starts`);

    const existing = (await prisma.project.findUnique({ where: { id }, select: { cutPlan: true } }))
      ?.cutPlan as null | {
      windows?: { sceneId: string }[];
      keeps?: { start: number; end: number }[];
      frameStretches?: { start: number; end: number }[];
    };
    const previousKeeps = existing?.keeps;

    // Merged onto what is stored, so a window keeps the reason it was given
    // even after somebody drags it — the reason then reads as the model's, with
    // the range as the person's, which is what actually happened.
    const previous = new Map((existing?.windows ?? []).map((window) => [window.sceneId, window]));
    const windows = input.windows.map((window) => ({
      ...(previous.get(window.sceneId) ?? {}),
      ...window,
    }));

    // Waits a frame cut removed stay removed, however the reviewer moved the
    // windows — except inside a pinned one, because a pin means this footage stays.
    const frameStretches = existing?.frameStretches ?? [];
    const keeps = keepsForWindows(windows, frameStretches);
    // Every window inside a removed wait. Stored, an empty plan would read as
    // no cut at all on some screens and as no video on others.
    if (keeps.length === 0) throw new ValidationError("That would remove the whole recording");
    const keptSeconds = Number(keeps.reduce((total, keep) => total + (keep.end - keep.start), 0).toFixed(3));
    const source = await prisma.videoAsset.findFirst({ where: { projectId: id, kind: "source" } });
    const duration = source?.durationSeconds ?? keptSeconds;

    await prisma.project.update({
      where: { id },
      data: {
        cutPlan: {
          keeps,
          keptSeconds,
          removedSeconds: Number(Math.max(0, duration - keptSeconds).toFixed(3)),
          windows,
          decidedBy: "reviewed",
          frameStretches: frameStretches.length > 0 ? frameStretches : undefined,
        } as unknown as Prisma.InputJsonValue,
      },
    });

    // Pinning changes nothing about the video: it says "stop re-choosing this
    // one", which only matters the next time the cut is asked for. Rebuilding
    // for it would spend a job producing a timeline identical to the one on
    // screen — and, worse, tell the user something was about to change when
    // nothing was.
    const moved =
      keeps.length !== (previousKeeps?.length ?? -1) ||
      keeps.some(
        (keep, index) =>
          Math.abs(keep.start - (previousKeeps?.[index]?.start ?? -1)) > 0.01 ||
          Math.abs(keep.end - (previousKeeps?.[index]?.end ?? -1)) > 0.01,
      );

    if (!moved) {
      return reply.code(200).send({ status: "saved", rebuilt: false, keptSeconds });
    }

    // Rebuild only. Re-planning here would overwrite what was just approved.
    const job = await jobQueue.enqueue({
      projectId: id,
      type: "autocut",
      payload: { finalise: true } as Prisma.InputJsonValue,
    });
    return reply.code(202).send({ status: "queued", rebuilt: true, jobId: job.id, keptSeconds });
  });

  /**
   * Asks for the windows again, leaving the words alone.
   *
   * A rewrite would change what is said; this changes only which few seconds
   * each line plays over. A pinned window is kept verbatim and never sent to
   * the model — a pin means "stop choosing this one".
   */
  app.post("/api/projects/:id/cut/replan", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);
    const job = await jobQueue.enqueue({
      projectId: id,
      type: "autocut",
      payload: { refit: true } as Prisma.InputJsonValue,
    });
    return reply.code(202).send({ status: "queued", jobId: job.id });
  });

  app.post("/api/projects/:id/voice", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);
    const input = voiceRequestSchema.parse(request.body ?? {});
    await requireProviders(id, ["voice"]);

    const job = await jobQueue.enqueue({
      projectId: id,
      type: "voice",
      payload: { voiceId: input.voiceId, sections: input.sections } as Prisma.InputJsonValue,
    });
    return reply.code(202).send({ status: "queued", jobId: job.id });
  });

  // Actions ------------------------------------------------------------------
  app.get("/api/projects/:id/actions", async (request) => {
    const id = projectId(request.params);
    // A missing project answers 404 here, as on every project route.
    await requireProject(id);
    return jsonSafe(await prisma.action.findMany({ where: { projectId: id }, orderBy: { timestamp: "asc" } }));
  });

  /** Mode A ingest: interaction metadata straight from the recorder. */
  app.post("/api/projects/:id/actions", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const input = actionsIngestSchema.parse(request.body);

    await prisma.$transaction(async (tx) => {
      await tx.action.deleteMany({ where: { projectId: id, source: "metadata" } });
      if (input.actions.length > 0) {
        await tx.action.createMany({
          data: input.actions.map((action) => ({
            projectId: id,
            timestamp: action.timestamp,
            type: action.type,
            source: "metadata" as const,
            label: action.label,
            x: action.target?.x,
            y: action.target?.y,
            width: action.target?.width,
            height: action.target?.height,
            confidence: action.confidence,
          })),
        });
      }
    });

    return { saved: input.actions.length };
  });

  // Timeline -----------------------------------------------------------------
  app.get("/api/projects/:id/timeline", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const timeline = await loadTimeline(id);
    if (!timeline) throw new NotFoundError("Timeline");
    return jsonSafe(timeline);
  });

  app.put("/api/projects/:id/timeline", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    // The body is fully validated against the timeline schema before it can be
    // stored: the editor is untrusted input like anything else.
    const input = timelinePutSchema.parse(request.body);
    const data = input.timeline as unknown as Prisma.InputJsonValue;

    const saved = await prisma.$transaction(async (tx) => {
      const existing = await tx.timeline.findUnique({ where: { projectId: id } });
      const version = (existing?.version ?? 0) + 1;
      const row = await tx.timeline.upsert({
        where: { projectId: id },
        create: { projectId: id, version, data },
        update: { version, data },
      });
      await tx.timelineRevision.create({ data: { projectId: id, version, data, createdBy: input.createdBy } });
      return row;
    });

    /**
     * Re-photograph the title card, so the dashboard shows what was edited.
     *
     * The thumbnail was taken once during processing and never again, so a
     * project whose card was retitled or recoloured went on showing the
     * version nobody had touched.
     *
     * Only when one is not already waiting. The editor autosaves, so a minute
     * of typing would otherwise enqueue a job per keystroke-pause — and since
     * the job reads the timeline when it runs rather than from its payload,
     * one queued job already covers every save made before it starts. That is
     * the debounce, and it needs no timer.
     *
     * Never blocks the save. A thumbnail is cosmetic; failing an edit because
     * a cosmetic job could not be queued would be the wrong trade, so this is
     * awaited only far enough to catch its own errors.
     */
    try {
      const alreadyQueued = await prisma.job.findFirst({
        where: { projectId: id, type: "thumbnail", status: { in: ["queued", "processing"] } },
        select: { id: true },
      });
      if (!alreadyQueued) await jobQueue.enqueue({ projectId: id, type: "thumbnail", maxAttempts: 1 });
    } catch (error) {
      request.log.warn({ err: error, projectId: id }, "could not queue a thumbnail refresh");
    }

    return { saved: true, version: saved.version, durationSeconds: timelineDuration(input.timeline) };
  });

  app.get("/api/projects/:id/timeline/revisions", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    return jsonSafe(
      await prisma.timelineRevision.findMany({
        where: { projectId: id },
        orderBy: { version: "desc" },
        take: 30,
        select: { id: true, version: true, createdAt: true, createdBy: true },
      }),
    );
  });

  // Render -------------------------------------------------------------------
  app.post("/api/projects/:id/render", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);
    const input = renderRequestSchema.parse(request.body ?? {});

    const timeline = await loadTimeline(id);
    if (!timeline) throw new ConflictError("Build a timeline before rendering");

    const active = await prisma.job.findFirst({
      where: { projectId: id, type: "render", status: { in: ["queued", "processing"] } },
      include: { renderJob: true },
    });
    if (active) {
      // Named, because the alternative reads as the chosen size being ignored:
      // the screen goes on showing the render that is running, at whatever size
      // *it* was started with, and nothing says the new request was refused.
      const current = active.renderJob;
      const size = current ? ` (${current.width}x${current.height} at ${current.fps}fps)` : "";
      throw new ConflictError(
        `A render is already in progress for this project${size}. Cancel it to start a different one.`,
      );
    }

    const { job, renderJob } = await prisma.$transaction(async (tx) => {
      const createdJob = await tx.job.create({ data: { projectId: id, type: "render", maxAttempts: 2 } });
      const createdRender = await tx.renderJob.create({
        data: {
          projectId: id,
          jobId: createdJob.id,
          width: input.width,
          height: input.height,
          fps: input.fps,
          crf: input.crf,
          // A snapshot, not a reference: edits made after clicking render must
          // not change the file that is currently encoding.
          timelineSnapshot: timeline.data as Prisma.InputJsonValue,
        },
      });
      return { job: createdJob, renderJob: createdRender };
    });
    // Written in a transaction, not through enqueue: say so, so a stopped worker wakes.
    jobQueue.announce();

    return reply.code(202).send({ id: renderJob.id, jobId: job.id, status: "queued" });
  });

  /**
   * A video the browser rendered, taken into the system as a finished export.
   *
   * Client-side rendering produces a Blob in a tab. Everything else about an
   * export — the list, the download, the project's status — hangs
   * off rows the worker writes at the end of `runRenderPipeline`. Without this
   * route a browser render would be a file somebody could save once and
   * nothing would know it happened.
   *
   * So this does what those last lines of the worker do, in the same order and
   * for the same reasons: publish the file first, then name it in a row.
   *
   * The rows are created at the end rather than reserved at the start. A
   * browser render has no server-side existence while it runs — it lives in a
   * tab and dies with it — so a job row waiting for it would only be a row the
   * worker might decide to pick up and render a second time.
   *
   * What stops this being a way to conjure exports: the project has to be
   * real, and the upload is held to the same size limit as any other. Somebody
   * uploading arbitrary bytes is storing their own file in their own project.
   *
   * With a `language` field (sent before the file), the upload is that
   * language's video instead — see `storeLanguageExport`.
   */
  app.post("/api/projects/:id/render/browser", async (request, reply) => {
    const id = projectId(request.params);
    const project = await requireProject(id);

    const file = await request.file();
    if (!file) throw new ValidationError("A rendered video is required");

    const fields = file.fields as Record<string, { value?: string } | undefined>;
    /** Reads and drops the upload, so a request refused before storing it still ends cleanly. */
    const discard = async () => {
      file.file.resume();
      if (!file.file.readableEnded) await new Promise((resolve) => file.file.once("end", resolve));
    };
    const refuse = async (error: unknown): Promise<never> => {
      await discard();
      throw error;
    };

    const language = fields.language?.value;
    if (language !== undefined) {
      const durationField = Number(fields.durationSeconds?.value);
      const stored = await storeLanguageExport({
        request,
        project,
        code: language,
        rendered: fields.rendered?.value,
        file: file.file,
        durationSeconds: Number.isFinite(durationField) && durationField > 0 ? durationField : 0,
        refuse,
      });
      return reply.code(201).send(stored);
    }

    const timeline = await loadTimeline(id);
    if (!timeline) return refuse(new ConflictError("Build a timeline before rendering"));

    const numberField = (name: string, fallback: number) => {
      const raw = fields[name]?.value;
      const parsed = raw === undefined ? Number.NaN : Number(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    };

    const width = Math.round(numberField("width", timeline.data ? 1920 : 1920));
    const height = Math.round(numberField("height", 1080));
    const fps = Math.round(numberField("fps", 30));
    const durationSeconds = numberField("durationSeconds", 0);

    const dir = await tempDir();
    const scratchPath = join(dir, "render.mp4");

    try {
      await pipeline(file.file, createWriteStream(scratchPath));
      if (file.file.truncated) {
        throw new ValidationError(
          `The rendered video is larger than the ${Math.round(limits.maxUploadBytes / (1024 * 1024))}MB limit`,
        );
      }

      const stored = await storage.upload({
        filename: downloadFilename(project.name, "mp4"),
        source: scratchPath,
        contentType: "video/mp4",
        prefix: "renders",
      });

      const { renderJob, asset } = await prisma.$transaction(async (tx) => {
        // Completed on creation: there is nothing for the worker to do, and a
        // queued job would be one it picks up and renders all over again.
        // no announce: completed, so no worker needs waking for it.
        const createdJob = await tx.job.create({
          data: {
            projectId: id,
            type: "render",
            status: "completed",
            progress: 1,
            startedAt: new Date(),
            completedAt: new Date(),
            payload: { renderedBy: "browser" } as Prisma.InputJsonValue,
          },
        });
        const createdRender = await tx.renderJob.create({
          data: {
            projectId: id,
            jobId: createdJob.id,
            width,
            height,
            fps,
            timelineSnapshot: timeline.data as Prisma.InputJsonValue,
          },
        });
        const createdAsset = await tx.videoAsset.create({
          data: {
            projectId: id,
            key: stored.key,
            filename: downloadFilename(project.name, "mp4"),
            mimeType: "video/mp4",
            sizeBytes: BigInt(stored.sizeBytes),
            durationSeconds,
            width,
            height,
            fps,
            kind: "render",
          },
        });
        await tx.renderOutput.create({
          data: {
            renderJobId: createdRender.id,
            assetId: createdAsset.id,
            key: stored.key,
            sizeBytes: BigInt(stored.sizeBytes),
            durationSeconds,
          },
        });
        await tx.project.update({ where: { id }, data: { status: "completed" } });
        return { renderJob: createdRender, asset: createdAsset };
      });

      return reply.code(201).send({
        renderId: renderJob.id,
        url: `/assets/${stored.key}`,
        downloadUrl: `/assets/${stored.key}?download`,
        filename: asset.filename,
        sizeBytes: stored.sizeBytes,
        durationSeconds,
      });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  /**
   * The render in flight, if there is one.
   *
   * A render takes minutes, and the id was only ever known to the tab that
   * started it — so reloading the page lost the progress bar while the render
   * carried on, and the screen offered to start a second one. The job is the
   * record of what is happening; this is how a fresh page finds it.
   *
   * `current`, not a list: exports already lists what finished, and only one
   * render at a time is worth showing.
   */
  /**
   * Stops a render.
   *
   * Marks the job cancelled and lets the worker notice: it reports progress on
   * every frame, and that write is what tells it. Nothing is killed — Remotion
   * tears its own browser down and the pipeline puts the project back to
   * `ready`, which is what it was a moment before.
   *
   * Idempotent. Cancelling a render that has already finished is a 409 rather
   * than a silent success, because the caller is about to tell somebody it
   * stopped.
   */
  app.post("/api/projects/:id/render/:renderId/cancel", async (request) => {
    const { renderId } = request.params as { renderId: string };
    const id = projectId(request.params);
    await requireProject(id);

    const renderJob = await prisma.renderJob.findFirst({
      where: { id: renderId, projectId: id },
      include: { job: true },
    });
    if (!renderJob) throw new NotFoundError("Render");

    const stopped = await jobQueue.cancel(renderJob.jobId);
    if (!stopped) {
      throw new ConflictError(
        `That render has already ${renderJob.job.status === "completed" ? "finished" : renderJob.job.status}`,
      );
    }

    // And put the project down.
    //
    // A running render notices the cancellation on its next frame and does this
    // itself. An orphaned one never will: if the machine holding it was
    // replaced — a deploy, a crash — the job row says `processing` with nobody
    // behind it, and cancelling leaves the project stuck on `rendering` for
    // ever, because the code that clears it lives in a worker that is gone.
    //
    // Conditional on the status it is replacing, so this cannot overwrite a
    // `completed` or `failed` that arrived in between, and harmless to do twice
    // when a live worker is about to do the same.
    await prisma.project.updateMany({
      where: { id, status: "rendering" },
      data: { status: "ready" },
    });

    return { id: renderJob.id, status: "cancelled" as const };
  });

  app.get("/api/projects/:id/render/current", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);

    const renderJob = await prisma.renderJob.findFirst({
      where: { projectId: id, job: { status: { in: ["queued", "processing"] } } },
      orderBy: { createdAt: "desc" },
      include: { job: true },
    });
    if (!renderJob) return null;

    const eta = await projectJobEta(renderJob.job, id);

    return jsonSafe({
      id: renderJob.id,
      status: renderJob.job.status,
      progress: renderJob.job.progress,
      step: renderJob.job.step,
      eta,
      jobId: renderJob.jobId,
      startedAt: renderJob.job.startedAt,
      // What it is rendering, not just how far along. Without this a progress
      // bar cannot say which render it belongs to — and a request for a second
      // one at a different size is refused with a 409 that then reads as the
      // chosen size having been ignored.
      width: renderJob.width,
      height: renderJob.height,
      fps: renderJob.fps,
    });
  });

  app.get("/api/projects/:id/render/:renderId", async (request) => {
    const { renderId } = request.params as { renderId: string };
    const id = projectId(request.params);
    await requireProject(id);

    const renderJob = await prisma.renderJob.findFirst({
      where: { id: renderId, projectId: id },
      include: { job: true, output: true },
    });
    if (!renderJob) throw new NotFoundError("Render");

    const eta = await projectJobEta(renderJob.job, id);

    return jsonSafe({
      id: renderJob.id,
      status: renderJob.job.status,
      progress: renderJob.job.progress,
      step: renderJob.job.step,
      eta,
      jobId: renderJob.jobId,
      error: renderJob.job.error,
      startedAt: renderJob.job.startedAt,
      completedAt: renderJob.job.completedAt,
      width: renderJob.width,
      height: renderJob.height,
      fps: renderJob.fps,
      output: renderJob.output
        ? { url: `/assets/${renderJob.output.key}`, sizeBytes: Number(renderJob.output.sizeBytes) }
        : null,
    });
  });

  /**
   * The narration, mixed down on its own.
   *
   * The editor preview renders the whole composition live and cannot always
   * hold realtime; when it slips it drags the audio back into sync, which is
   * audible as stuttering narration even when every clip is correct. This is
   * the same mix the render will contain, without the video in the way.
   */
  app.get("/api/projects/:id/narration.mp3", async (request, reply) => {
    const id = projectId(request.params);
    await requireProject(id);

    const stored = await prisma.timeline.findUnique({ where: { projectId: id } });
    if (!stored) throw new NotFoundError("Timeline");
    const timeline = validateTimeline(stored.data);

    const storage = createStorage();
    const playable = timeline.audio.filter((track) => track.enabled && Boolean(track.assetKey));
    if (playable.length === 0) throw new ValidationError("This project has no audio yet");

    const tracks = await Promise.all(
      playable.map(async (track: (typeof playable)[number]) => ({
        path: await storage.resolvePath(track.assetKey!),
        startAt: track.startAt,
        duration: track.duration,
        trimStart: track.trimStart,
        volume: track.volume,
        fadeIn: track.fadeIn,
        fadeOut: track.fadeOut,
      })),
    );

    const total = Math.max(...playable.map((track: (typeof playable)[number]) => track.startAt + track.duration));
    const scratch = await tempDir();
    const output = join(scratch, "narration.mp3");

    try {
      await mixAudioTracks(tracks, output, total);
      // Read rather than stream: the file has to survive long enough to be sent,
      // and deleting the scratch directory underneath a stream is a race.
      const audio = await readFile(output);
      return reply.header("content-type", "audio/mpeg").header("cache-control", "no-store").send(audio);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  /**
   * Every export still on disk, newest first.
   *
   * The worker keeps the last five; anything older has been deleted along with
   * its file, so this list is exactly what can still be downloaded rather than
   * a history with dead links in it.
   */
  app.get("/api/projects/:id/exports", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);

    const outputs = await prisma.renderOutput.findMany({
      where: { renderJob: { projectId: id } },
      orderBy: { createdAt: "desc" },
      include: { renderJob: { select: { width: true, height: true, fps: true, format: true } } },
    });

    return outputs.map((output) => ({
      id: output.id,
      url: `/assets/${output.key}`,
      sizeBytes: Number(output.sizeBytes),
      durationSeconds: output.durationSeconds,
      createdAt: output.createdAt,
      width: output.renderJob.width,
      height: output.renderJob.height,
      fps: output.renderJob.fps,
      format: output.renderJob.format,
    }));
  });

  app.get("/api/projects/:id/output", async (request) => {
    const id = projectId(request.params);
    await requireProject(id);
    const latest = await prisma.renderJob.findFirst({
      where: { projectId: id, output: { isNot: null } },
      orderBy: { createdAt: "desc" },
      include: { output: true },
    });
    if (!latest?.output) throw new NotFoundError("Rendered video");

    const asset = latest.output.assetId
      ? await prisma.videoAsset.findUnique({
          where: { id: latest.output.assetId },
          select: { filename: true },
        })
      : null;

    // Only ever a URL the API serves — internal paths are never exposed.
    //
    // Two of them, because they are different requests. `url` is for the
    // player, which streams and seeks. `downloadUrl` carries ?download, which
    // makes the response say "save this" — an `<a download>` cannot, because on
    // object storage the bytes come from another origin and browsers ignore the
    // attribute there.
    return {
      url: `/assets/${latest.output.key}`,
      downloadUrl: `/assets/${latest.output.key}?download`,
      filename: asset?.filename ?? null,
      sizeBytes: Number(latest.output.sizeBytes),
      durationSeconds: latest.output.durationSeconds,
      renderId: latest.id,
    };
  });
}
