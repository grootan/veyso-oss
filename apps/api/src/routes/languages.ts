import { randomUUID } from "node:crypto";
import { PassThrough, type Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Zip, ZipPassThrough } from "fflate";
import { z } from "zod";
import {
  AppError,
  LANGUAGES,
  GENERIC_LANGUAGE_ERROR,
  NotFoundError,
  REVOICE_ERROR,
  ValidationError,
  depthFor,
  failedUpdate,
  languageCues,
  languageIsMade,
  madeVersionOf,
  downloadFilename,
  languageByCode,
  languageFilename,
  languageKeyPrefix,
  lineBudget,
  measureLine,
  launchFingerprint,
  launchSourceLines,
  launchVersionTimeline,
  readTexts,
  restoredFields,
  screenTextMaximum,
  sourceLanguageOf,
  targetLanguages,
  textLimit,
  type Alignment,
  type Eta,
  type Language,
  type LanguageCode,
  type LanguageDepth,
  type SourceLine,
  type Timeline,
  type TimelineLanguageLine,
  keepsScreenMarks,
} from "@veyso/core";
import { Prisma, cancelDeadJob, jobCannotFinish, jobQueue, loadDemoSource, prisma } from "@veyso/database";
import { contentDisposition, createStorage } from "@veyso/media";
import { etaOf, typicalNow } from "../eta.js";
import { signZipLink, verifyZipLink } from "../download-link.js";
import { projectId, requireProject } from "./projects.js";

/**
 * A finished video in other languages: the list the page shows,
 * the request that makes some, script review and revoicing, edits to the
 * words on screen, and one zip of everything. A product demo's language is
 * voiced without a picture of its own; its MP4 is the browser's export of
 * the language's timeline (see `render/browser` in projects.ts).
 *
 * Every write that moves a language into a new status also gives it the job
 * that will move it on, in the same conditional write, inside the transaction
 * that creates the job. A row never names a job that does not exist, a status
 * never waits on a job that was never made, and two requests racing for the
 * same transition cannot both win: the second finds the status already moved
 * and rolls its job back.
 */

const storage = createStorage();

export type LanguageStatus = "translating" | "review" | "voicing" | "revoicing" | "ready" | "failed";

/** Statuses with a job that will move the language on by itself. */
const IN_PROGRESS: readonly string[] = ["translating", "voicing", "revoicing"];

/** What a language says when its job died without the worker saying why, and after a free revoice did not finish. */
export { GENERIC_LANGUAGE_ERROR, REVOICE_ERROR };

/**
 * The extension each of a language's files is named with, by what it is
 * rather than by its storage key, so no two of one language's files can share
 * a name. The audio is MP3 because that is what `mixAudioTracks` writes.
 */
const FILE_EXTENSIONS = { videoKey: "mp4", audioKey: "mp3", vttKey: "vtt", srtKey: "srt", scriptKey: "txt" } as const;

/** Whether a language would have to be made again to be current. */
function needsRemake(row: { status: string }, outOfDate: boolean): boolean {
  return row.status === "failed" || (outOfDate && !IN_PROGRESS.includes(row.status));
}

/** One translated line as the worker stores it. Fields this file does not read are kept as they are. */
const storedLineSchema = z
  .object({
    id: z.string(),
    english: z.string(),
    text: z.string().default(""),
    budget: z.number().default(0),
    startAt: z.number().default(0),
    seconds: z.number().default(0),
    runsLong: z.boolean().default(false),
    /** Changed by the customer since it was last voiced; a revoice speaks only these. */
    edited: z.boolean().default(false),
    /** The line's voiced clip and how long it runs, once voiced. */
    clipKey: z.string().optional(),
    clipSeconds: z.number().optional(),
    /** The voice's character timings; read by `readAlignment`, which keeps only a well-formed one. */
    alignment: z.unknown().optional(),
  })
  .passthrough();

type StoredLine = z.infer<typeof storedLineSchema>;

/** The stored lines that can be read, in order. A malformed entry is left out of the view rather than failing it. */
function storedLines(value: unknown): StoredLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((line) => {
    const parsed = storedLineSchema.safeParse(line);
    return parsed.success ? [parsed.data] : [];
  });
}

const isNumbers = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((one) => typeof one === "number" && Number.isFinite(one));

/** A stored alignment, if it is one: the same number of characters, starts and ends. */
function readAlignment(value: unknown): Alignment | null {
  const a = value as Partial<Alignment> | null | undefined;
  if (!a || !Array.isArray(a.characters) || !a.characters.every((one) => typeof one === "string")) return null;
  if (!isNumbers(a.starts) || !isNumbers(a.ends)) return null;
  if (a.starts.length !== a.characters.length || a.ends.length !== a.characters.length) return null;
  return { characters: a.characters, starts: a.starts, ends: a.ends };
}

/** A stored depth as one: anything but "video" is voice. */
const depthOf = (value: string): LanguageDepth => (value === "video" ? "video" : "voice");

/** What the page needs of a language's row. */
type LanguageRow = {
  language: string;
  status: string;
  depth: string;
  texts: unknown;
  sourceFingerprint: string;
  error: string | null;
  lines: unknown;
  videoKey: string | null;
  audioKey: string | null;
  vttKey: string | null;
  srtKey: string | null;
  scriptKey: string | null;
  updatedAt: Date;
  /** The job making it, which the page and the jobs menu both count down by. */
  jobId?: string | null;
};

/** What a language's running job says about itself, for the tab and the drawer. */
export interface LanguageJob {
  step: string | null;
  progress: number;
  eta: Eta;
}

const assetLink = (key: string | null) => (key ? `/assets/${key}?download` : undefined);

/**
 * One language as the page shows it. Exported for the test.
 */
export function toLanguageView(row: LanguageRow, currentFingerprint: string | null, job: LanguageJob | null = null) {
  const making = IN_PROGRESS.includes(row.status);
  const language = languageByCode(row.language);
  const lines = storedLines(row.lines);
  const outOfDate = currentFingerprint !== null && row.sourceFingerprint !== currentFingerprint;
  const downloads = Object.fromEntries(
    Object.entries({
      video: assetLink(row.videoKey),
      audio: assetLink(row.audioKey),
      vtt: assetLink(row.vttKey),
      srt: assetLink(row.srtKey),
      script: assetLink(row.scriptKey),
    }).filter(([, url]) => url !== undefined),
  ) as { video?: string; audio?: string; vtt?: string; srt?: string; script?: string };

  return {
    code: row.language,
    name: language?.name ?? row.language,
    nativeName: language?.nativeName ?? row.language,
    direction: language?.direction ?? "ltr",
    status: row.status as LanguageStatus,
    depth: depthOf(row.depth),
    /** Whether this language can be made as the whole video, words on screen included. */
    wholeVideo: language?.wholeVideo ?? false,
    outOfDate,
    lines: lines.map((line) => ({
      id: line.id,
      english: line.english,
      text: line.text,
      budget: line.budget,
      startAt: line.startAt,
      seconds: line.seconds,
      runsLong: line.runsLong,
      edited: line.edited,
      ...(line.clipKey !== undefined ? { clipKey: line.clipKey } : {}),
      ...(line.clipSeconds !== undefined ? { clipSeconds: line.clipSeconds } : {}),
    })),
    texts: readTexts(row.texts),
    /** The subtitles the voiced lines make, as the editor and the browser export show them. */
    cues: languageCues(
      lines.map((line): TimelineLanguageLine => ({
        id: line.id,
        text: line.text,
        startAt: line.startAt,
        seconds: line.seconds,
        clipKey: line.clipKey,
        clipSeconds: line.clipSeconds,
        alignment: readAlignment(line.alignment),
      })),
      row.language,
    ),
    runsLong: lines.filter((line) => line.runsLong).length,
    // A failed language always says why; a ready one may carry the reason a free revoice did not finish.
    error: row.status === "failed" ? (row.error ?? GENERIC_LANGUAGE_ERROR) : (row.error ?? null),
    /** Whether it may be discarded: a script waiting in review, or a failed language. */
    canDiscard: row.status === "review" || row.status === "failed",
    downloads,
    /**
     * This language as it is now, for its browser export to say what it was
     * rendered from (`rendered`): any change to the row changes it, and an
     * upload rendered from an older one is refused.
     */
    revision: row.updatedAt.toISOString(),
    // Only while it is being made; a finished language's last job still reports its final step.
    progress: making ? (job?.progress ?? 0) : null,
    step: making ? (job?.step ?? null) : null,
    eta: making ? (job?.eta ?? null) : null,
    jobId: making ? (row.jobId ?? null) : null,
  };
}

/** The running job of each language being made, with its time left. */
async function languageJobsOf(
  rows: { id: string; status: string; jobId: string | null }[],
): Promise<Map<string, LanguageJob>> {
  const making = rows.filter((row) => IN_PROGRESS.includes(row.status) && row.jobId);
  if (making.length === 0) return new Map();
  const [jobs, typical] = await Promise.all([
    prisma.job.findMany({
      where: { id: { in: making.map((row) => row.jobId as string) } },
      select: {
        id: true,
        type: true,
        status: true,
        step: true,
        progress: true,
        startedAt: true,
        updatedAt: true,
        lockedAt: true,
        payload: true,
      },
    }),
    typicalNow(),
  ]);
  const jobOf = new Map(jobs.map((job) => [job.id, job]));
  const now = Date.now();
  const out = new Map<string, LanguageJob>();
  for (const row of making) {
    const job = jobOf.get(row.jobId as string);
    if (job) out.set(row.id, { step: job.step, progress: job.progress, eta: etaOf(job, typical, null, now) });
  }
  return out;
}

export type LanguageView = ReturnType<typeof toLanguageView>;

/** Why a video has nothing a language could be made from. */
type Blocked = { code: "no_timeline" | "no_narration" | "version_not_ready"; message: string };

/** What this video's languages are made from, as of now. */
interface Source {
  kind: "demo" | "launch";
  source: LanguageCode;
  launchVersionId: string | null;
  /** For a launch video's zip name. */
  versionNumber: number | null;
  lines: SourceLine[];
  /** A product demo's timeline, whose words on screen a whole-video language translates; null for a launch video. */
  timeline: Timeline | null;
  /**
   * A launch film whose page was kept, so a whole-video language can draw it
   * again: the English it shows and its length, for the quote. Null for a
   * product demo, and for a film made before its page was kept.
   */
  page: { screenCharacters: number; durationSeconds: number } | null;
  /** Null when there is nothing to fingerprint yet, so no language can be out of date against it. */
  fingerprint: string | null;
  blocked: Blocked | null;
}

/**
 * The source of a project's languages: the product demo's timeline and the
 * narration on it, or one launch version's script and film.
 */
async function loadSource(project: { id: string; kind: string }, version: string | undefined): Promise<Source> {
  if (project.kind === "launch") {
    if (!version) throw new ValidationError("Say which version of the launch video");
    const row = await prisma.launchVersion.findFirst({ where: { id: version, projectId: project.id } });
    if (!row || row.status === "removed") throw new NotFoundError("Version");
    const base = {
      kind: "launch" as const,
      source: "en" as const,
      launchVersionId: row.id,
      versionNumber: row.number,
      timeline: null,
      page:
        row.pageKey && row.durationSeconds
          ? { screenCharacters: row.screenCharacters ?? 0, durationSeconds: row.durationSeconds }
          : null,
    };
    if (row.status !== "ready" || !row.videoKey || !row.durationSeconds || row.durationSeconds <= 0) {
      return {
        ...base,
        lines: [],
        fingerprint: null,
        blocked: { code: "version_not_ready", message: "This version is not finished yet" },
      };
    }
    const made = await prisma.job.findUnique({ where: { id: row.jobId }, select: { result: true } });
    const lines = launchSourceLines(row.script ?? "", row.durationSeconds, launchVersionTimeline(made?.result));
    return {
      ...base,
      lines,
      fingerprint: launchFingerprint(row),
      blocked:
        lines.length === 0 ? { code: "no_narration", message: "This video has no narration to translate" } : null,
    };
  }

  if (version) throw new ValidationError("Only a launch video has versions");
  const transcript = await prisma.transcript.findUnique({
    where: { projectId: project.id },
    select: { language: true },
  });
  const base = {
    kind: "demo" as const,
    source: sourceLanguageOf(transcript?.language),
    launchVersionId: null,
    versionNumber: null,
    page: null,
  };
  const demo = await loadDemoSource(project.id);
  if (!demo) {
    return {
      ...base,
      lines: [],
      timeline: null,
      fingerprint: null,
      blocked: { code: "no_timeline", message: "Finish editing the video first" },
    };
  }
  const { lines, fingerprint, timeline } = demo;
  return {
    ...base,
    lines,
    timeline,
    fingerprint,
    blocked:
      lines.length === 0
        ? { code: "no_narration", message: "This video has no narration, so there is nothing to translate" }
        : null,
  };
}

/** Refuses a request to make a language from this source, for the reason it cannot be. */
function requireMakeable(source: Source): asserts source is Source & { fingerprint: string } {
  if (source.blocked) throw new AppError(source.blocked.message, 409, source.blocked.code);
  // Unreachable: a source that is not blocked has been fingerprinted.
  if (source.fingerprint === null) throw new AppError("Finish editing the video first", 409, "no_timeline");
}

/**
 * The depth a language is made at from this source: the whole video only for
 * a product demo, and only where the language supports it. A launch video's
 * film is finished, so its languages are voice.
 */
function depthFrom(source: Source, language: Language, asked: LanguageDepth): LanguageDepth {
  return canDrawWords(source) ? depthFor(language, asked) : "voice";
}

/**
 * Whether this source's words on screen can be translated: a product demo's
 * always, a launch film's when its page was kept and shows words.
 */
function canDrawWords(source: Source): boolean {
  return source.kind === "demo" || (source.page !== null && source.page.screenCharacters > 0);
}

/**
 * Whether a language made again keeps its depth on the row until the new
 * translation lands, the job carrying the new one: true for a language that
 * was made. Its files were made at the depth it has, and until the new voice
 * lands they are what it is. A language with no files has nothing to go back
 * to, and says its new depth at once.
 */
const deferDepth = (row: { videoKey: string | null; audioKey: string | null }) => languageIsMade(row);

/**
 * What the write that starts a remake keeps of the version a made language
 * had (`madeVersionOf`): written in that same guarded write, so the record is
 * exactly the row the remake replaced. Nothing is written for a language that
 * was never made, or one already being made again — it keeps the record it has.
 */
function keepMade(row: Parameters<typeof madeVersionOf>[0]): { made?: Prisma.InputJsonValue } {
  const made = madeVersionOf(row);
  return made ? { made: made as unknown as Prisma.InputJsonValue } : {};
}

/**
 * The write that puts a made language back as the version it kept
 * (`restoredFields`): its voiced lines, words on screen, depth, fingerprint
 * and fingerprint, and lets the record go. A row with no record only gets a
 * fingerprint that matches nothing.
 */
function restoreMade(made: unknown) {
  const { lines, texts, ...rest } = restoredFields(made);
  return {
    ...rest,
    ...(lines ? { lines: lines as Prisma.InputJsonValue } : {}),
    ...(texts ? { texts: texts as Prisma.InputJsonValue } : {}),
    made: Prisma.DbNull,
  };
}

/**
 * Marks languages whose job can no longer move them on as failed, so a worker
 * that died mid-job does not leave a language "making" for ever, and the
 * customer can ask for it again. A job that can no longer
 * finish is one that ended, is gone, or whose worker died with no attempts
 * left (`jobCannotFinish`). The worker marks its own failures; this is for the
 * ones it could not.
 *
 * A dead job is cancelled before its language is settled, and only if it is
 * still quiet when the cancel lands (`cancelDeadJob`): one whose worker
 * reported in since it was read is alive and is left alone. A worker that is
 * somehow still alive after a cancel finds the row no longer its own when it
 * comes to write its files (every write is guarded on status and job), so it
 * does not keep a language this marked failed.
 *
 * Two exceptions keep a language that was already made. A free revoice that
 * died must not turn a made language into a failed one that drops out of the
 * downloads: it goes back to ready, saying the
 * changed lines were not voiced, and those lines keep their flags. And a
 * made language being made again still has the files it was ready with: it
 * goes back to ready with them and the version they belong to (`restoreMade`),
 * saying the update did not finish — out of date if it was, current if it was
 * only being raised to the whole video.
 */
async function settleStale<
  T extends { id: string; status: string; jobId: string | null; videoKey: string | null; audioKey: string | null },
>(rows: T[]): Promise<T[]> {
  const making = rows.filter((row) => IN_PROGRESS.includes(row.status));
  if (making.length === 0) return rows;
  const jobIds = making.flatMap((row) => (row.jobId ? [row.jobId] : []));
  const jobs = await prisma.job.findMany({
    where: { id: { in: jobIds } },
    select: { id: true, status: true, attemptCount: true, maxAttempts: true, lockedAt: true, updatedAt: true },
  });
  const jobOf = new Map(jobs.map((job) => [job.id, job]));
  const now = Date.now();
  const quiet = making.filter((row) => jobCannotFinish(row.jobId ? jobOf.get(row.jobId) : undefined, now));
  if (quiet.length === 0) return rows;
  // Stopped first, so a worker still running cannot write after the rows are
  // settled. A job that ended or is gone needs no stopping; a running one is
  // stopped only if it is still quiet now (`cancelDeadJob`). One that reported
  // in since the read is alive and is left to finish.
  const dead: T[] = [];
  for (const row of quiet) {
    const job = row.jobId ? jobOf.get(row.jobId) : undefined;
    if (!job || job.status !== "processing" || (await cancelDeadJob(job.id))) dead.push(row);
  }
  if (dead.length === 0) return rows;
  // The files as they are after the stop, not as first read: a worker may
  // have written them in between.
  const filesNow = new Map(
    (
      await prisma.videoLanguage.findMany({
        where: { id: { in: dead.map((row) => row.id) } },
        select: { id: true, videoKey: true, audioKey: true, made: true },
      })
    ).map((row) => [row.id, { videoKey: row.videoKey, audioKey: row.audioKey, made: row.made as unknown }]),
  );
  const settledRows = new Map<string, ReturnType<typeof settledAs>>();
  for (const row of dead) {
    const files = filesNow.get(row.id) ?? { videoKey: row.videoKey, audioKey: row.audioKey, made: null };
    const data = settledAs({ status: row.status, ...files });
    // Guarded on the job it was waiting for: a request that has since given it
    // a new job has moved it on, and that stands.
    const settled = await prisma.videoLanguage.updateMany({
      where: { id: row.id, status: row.status, jobId: row.jobId },
      data,
    });
    if (settled.count > 0) settledRows.set(row.id, data);
  }
  return rows.map((row) => {
    const data = settledRows.get(row.id);
    if (!data) return row;
    // As read back: a record let go is null, not the marker that writes it.
    return { ...row, ...data, ...(data.made ? { made: null } : {}) } as T;
  });
}

/**
 * Where a language whose job died is left: ready again after a revoice; ready
 * as the version it had, with its files, when a remake of a made language did
 * not finish (`failedUpdate`, `restoreMade`); failed otherwise.
 */
function settledAs(row: {
  status: string;
  videoKey: string | null;
  audioKey: string | null;
  made: unknown;
}): { status: LanguageStatus; error: string | null } & Partial<ReturnType<typeof restoreMade>> {
  if (row.status === "revoicing") return { status: "ready", error: REVOICE_ERROR };
  const kept = failedUpdate(row);
  if (kept) return { ...restoreMade(row.made), status: "ready", error: kept.error };
  return { status: "failed", error: GENERIC_LANGUAGE_ERROR };
}

/** A project's languages for this source, as they now stand. */
async function languagesOf(projectId: string, source: Source) {
  return settleStale(
    await prisma.videoLanguage.findMany({
      where: { projectId, launchVersionId: source.launchVersionId },
      orderBy: { createdAt: "asc" },
    }),
  );
}

/** A conditional write lost its race: the language moved on since it was read. */
class LanguageMovedError extends AppError {
  constructor() {
    super("This language changed meanwhile; reload and try again", 409, "conflict");
  }
}

const params = z.object({ id: z.string().uuid(), code: z.string().min(2).max(12) });
const versionQuery = z.object({ version: z.string().uuid().optional() });

/** The path and query of a route that acts on one language. */
function oneLanguageRequest(request: FastifyRequest) {
  const { id, code } = params.parse(request.params);
  const { version } = versionQuery.parse(request.query ?? {});
  return { id, code, version };
}

/** A project's source and one of its languages, for the routes that act on one. */
async function oneLanguage(project: { id: string; kind: string }, code: string, version: string | undefined) {
  const language = languageByCode(code);
  if (!language) throw new NotFoundError("Language");
  const source = await loadSource(project, version);
  const [row] = (await languagesOf(project.id, source)).filter((one) => one.language === language.code);
  if (!row) throw new NotFoundError("Language");
  const outOfDate = source.fingerprint !== null && row.sourceFingerprint !== source.fingerprint;
  return { id: project.id, language, source, row, outOfDate };
}

/** `name`, or `name-2`, `name-3`… before the extension, whichever is not yet in `taken`; then taken. */
export function uniqueName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let candidate = name;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${stem}-${n}${extension}`;
  taken.add(candidate);
  return candidate;
}

export async function registerLanguageRoutes(app: FastifyInstance): Promise<void> {
  /**
   * The language table for this video: the languages it has and those it
   * could have.
   */
  app.get("/api/projects/:id/languages", async (request) => {
    const id = projectId(request.params);
    const { version } = versionQuery.parse(request.query ?? {});
    const project = await requireProject(id);
    const source = await loadSource(project, version);
    const rows = await languagesOf(id, source);
    const jobs = await languageJobsOf(rows);
    const targets = targetLanguages(source.source);
    const made = new Set(rows.map((row) => row.language));
    return {
      source: source.source,
      languages: rows.map((row) => {
        const language = languageByCode(row.language);
        const view = toLanguageView(row, source.fingerprint, jobs.get(row.id) ?? null);
        /**
         * Whether "Update" or "Try again" would be accepted now: the same
         * checks the server makes, so the page never disables what the server
         * would allow.
         */
        const canRemake = language !== undefined && needsRemake(row, view.outOfDate) && source.blocked === null;
        /**
         * Whether "Translate the whole video" (an update to `video`) would be
         * accepted now. Only a product demo's language can be raised.
         */
        const canRaise =
          canDrawWords(source) &&
          language !== undefined &&
          language.wholeVideo &&
          row.status === "ready" &&
          view.depth === "voice" &&
          source.blocked === null;
        return { ...view, wholeVideo: view.wholeVideo && canDrawWords(source), canRemake, canRaise };
      }),
      available: targets
        .filter((language) => !made.has(language.code))
        .map((language) => ({
          code: language.code,
          name: language.name,
          nativeName: language.nativeName,
          direction: language.direction,
          wholeVideo: language.wholeVideo && canDrawWords(source),
        })),
      canTranslate: source.blocked === null,
      /** Whether the whole video can be translated here at all: false for a launch film made before its words were kept. */
      canDrawWords: canDrawWords(source),
      ...(source.blocked ? { reason: source.blocked.code } : {}),
    };
  });

  /**
   * Makes the chosen languages, creating every row and its job in one
   * transaction — all of them or none. A language that already exists is
   * refused unless it failed or the English has changed under it (and it is
   * not being made), in which case it is made again.
   */
  app.post("/api/projects/:id/languages", async (request, reply) => {
    const id = projectId(request.params);
    const body = z
      .object({
        languages: z.array(z.string().min(2).max(12)).min(1).max(LANGUAGES.length),
        review: z.boolean(),
        /**
         * Asked of every language; one that cannot be made as the whole video
         * is made at voice. Unsaid, a language made again keeps its depth and
         * a new one is voice.
         */
        depth: z.enum(["voice", "video"]).optional(),
        version: z.string().uuid().optional(),
      })
      .parse(request.body ?? {});
    const project = await requireProject(id);
    const source = await loadSource(project, body.version);
    requireMakeable(source);

    const chosen: Language[] = [];
    for (const code of new Set(body.languages)) {
      const language = targetLanguages(source.source).find((one) => one.code === code);
      if (!language)
        throw new AppError(`"${code}" is not a language this video can be made in`, 400, "invalid_language");
      chosen.push(language);
    }

    const existing = (await languagesOf(id, source)).filter((row) => chosen.some((one) => one.code === row.language));
    const taken = existing.filter(
      (row) =>
        row.status !== "failed" && (row.sourceFingerprint === source.fingerprint || IN_PROGRESS.includes(row.status)),
    );
    if (taken.length > 0) {
      throw new AppError("Some of these languages are already made or being made", 409, "already_exists", {
        languages: taken.map((row) => row.language),
      });
    }

    const askedOf = (language: Language): LanguageDepth => {
      const before = existing.find((row) => row.language === language.code);
      return body.depth ?? (before ? depthOf(before.depth) : "voice");
    };
    const depths = new Map(chosen.map((language) => [language.code, depthFrom(source, language, askedOf(language))]));

    let ids: string[];
    try {
      ids = await prisma.$transaction(async (tx) => {
        const made: string[] = [];
        for (const language of chosen) {
          const before = existing.find((row) => row.language === language.code);
          const languageId = before?.id ?? randomUUID();
          const job = await tx.job.create({
            data: {
              projectId: id,
              type: "translate",
              // The depth goes with the job, which writes it when the
              // translation lands (see `deferDepth`).
              payload: { languageId, review: body.review, depth: depths.get(language.code)! } as Prisma.InputJsonValue,
              // Once: a failed language can be asked for again, and a retry
              // would pay the provider twice for it.
              maxAttempts: 1,
            },
          });
          // A language made again keeps its words on screen: the worker
          // translates them afresh and keeps an edit whose English is unchanged.
          const fields = {
            status: "translating",
            jobId: job.id,
            ...(before && deferDepth(before) ? {} : { depth: depths.get(language.code)! }),
            sourceFingerprint: source.fingerprint,
            lines: [] as Prisma.InputJsonValue,
            error: null,
            // The version a made language had, kept until the new voice lands.
            ...(before ? keepMade(before) : {}),
          };
          if (before) {
            // Made again: guarded on the row as it was read, so a request that
            // moved it meanwhile wins and this one rolls back whole.
            const moved = await tx.videoLanguage.updateMany({
              where: { id: before.id, status: before.status, updatedAt: before.updatedAt },
              data: fields,
            });
            if (moved.count === 0) throw new LanguageMovedError();
          } else {
            await tx.videoLanguage.create({
              data: {
                id: languageId,
                projectId: id,
                launchVersionId: source.launchVersionId,
                language: language.code,
                ...fields,
              },
            });
          }
          made.push(languageId);
        }
        return made;
      });
      // Written in a transaction, not through enqueue: say so, so a stopped worker wakes.
      jobQueue.announce();
    } catch (error) {
      // Two requests for the same new language: the second breaks the unique
      // index and its whole transaction, jobs included, never was.
      if ((error as { code?: string }).code === "P2002") {
        throw new AppError("Some of these languages are already being made", 409, "already_exists");
      }
      throw error;
    }

    const rows = await prisma.videoLanguage.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: "asc" } });
    return reply.code(202).send({
      languages: rows.map((row) => toLanguageView(row, source.fingerprint)),
    });
  });

  /**
   * Edits translated lines and the words on screen.
   *
   * Lines: any line while the script waits for review, or, once ready, only
   * the lines that ran long — the ones a free revoice is for.
   *
   * Words on screen: any of a whole-video language's, while it waits for
   * review or once it is ready. They are drawn, not spoken, so an edit costs
   * nothing and is seen at the next export. Each is flagged when it runs past
   * what its English allows, and refused past what its place on screen holds.
   *
   * Both in one conditional write, so an edit racing a voicing or a remake
   * wins or loses whole. A text edit also clears the language's exported MP4,
   * which drew the old words.
   *
   * Nothing on an out-of-date language is edited — its lines and texts are of
   * English that has changed — so it is updated first.
   */
  app.patch("/api/projects/:id/languages/:code", async (request) => {
    const body = z
      .object({
        lines: z
          .array(z.object({ id: z.string().min(1).max(64), text: z.string().trim().min(1).max(2000) }))
          .min(1)
          .max(500)
          .optional(),
        texts: z
          .array(z.object({ id: z.string().min(1).max(80), text: z.string().trim().min(1).max(600) }))
          .min(1)
          .max(500)
          .optional(),
      })
      .refine((value) => value.lines !== undefined || value.texts !== undefined, {
        message: "Say which lines or texts to change",
      })
      .parse(request.body ?? {});
    const asked = oneLanguageRequest(request);
    const project = await requireProject(asked.id);
    const { source, language, row, outOfDate } = await oneLanguage(project, asked.code, asked.version);
    if (outOfDate) throw new AppError("The English changed; update this language first", 409, "out_of_date");

    const data: { lines?: Prisma.InputJsonValue; texts?: Prisma.InputJsonValue; videoKey?: null } = {};

    if (body.lines) {
      const lines = storedLines(row.lines);
      const runsLong = lines.some((line) => line.runsLong);
      if (row.status !== "review" && !(row.status === "ready" && runsLong)) {
        throw new AppError("This language cannot be edited now", 409, "not_editable");
      }
      const byId = new Map(lines.map((line) => [line.id, line]));
      for (const edit of body.lines) {
        const line = byId.get(edit.id);
        if (!line) throw new ValidationError(`Line ${edit.id} is not in this language`);
        if (row.status !== "ready") continue;
        if (!line.runsLong) {
          throw new AppError("Only a line that runs long can be changed once a language is ready", 409, "not_editable");
        }
        /**
         * A revoice is free, so what it may speak is bounded: a changed line may
         * run to half again its budget, room to rephrase but not to buy unlimited
         * voice for nothing.
         */
        const budget = line.budget > 0 ? line.budget : lineBudget(line.seconds, language);
        if (measureLine(edit.text, language) > budget * 1.5) {
          throw new AppError(`Line ${edit.id} is too long for the time it has`, 400, "line_too_long", {
            id: edit.id,
            budget,
          });
        }
      }

      const edits = new Map(body.lines.map((edit) => [edit.id, edit.text]));
      data.lines = lines.map((line) => {
        const text = edits.get(line.id);
        if (text === undefined || text === line.text) return line;
        // In review every line is voiced anyway; once ready, the edited ones are what a revoice speaks.
        return { ...line, text, ...(row.status === "ready" ? { edited: true } : {}) };
      }) as unknown as Prisma.InputJsonValue;
    }

    if (body.texts) {
      // A launch film's words are drawn into its picture when it is voiced, so
      // they change only before then; a demo's are drawn by its export.
      const open = row.status === "review" || (row.status === "ready" && row.launchVersionId === null);
      if (!open || depthOf(row.depth) !== "video") {
        throw new AppError("This language's words on screen cannot be edited now", 409, "not_editable");
      }
      const texts = readTexts(row.texts);
      const byId = new Map(texts.map((text) => [text.id, text]));
      for (const edit of body.texts) {
        const text = byId.get(edit.id);
        if (!text) throw new ValidationError(`Text ${edit.id} is not in this language`);
        // What its place on screen holds; past this the video could not be drawn.
        const maximum = screenTextMaximum(text);
        if ([...edit.text].length > maximum) {
          throw new AppError(`Text ${edit.id} is longer than its place on screen holds`, 400, "text_too_long", {
            id: edit.id,
            maximum,
          });
        }
        // A film's text keeps the numbers and the marked words its place on screen fills in.
        if (text.id.startsWith("page:") && !keepsScreenMarks(text.english, edit.text)) {
          throw new AppError(
            `Text ${edit.id} must keep every {1}, {2}… and <a>…</a> of the English, in order`,
            400,
            "text_marks_lost",
            { id: edit.id },
          );
        }
      }
      const edits = new Map(body.texts.map((edit) => [edit.id, edit.text]));
      data.texts = texts.map((text) => {
        const edited = edits.get(text.id);
        if (edited === undefined || edited === text.text) return text;
        const limit = textLimit(text.english, language, screenTextMaximum(text));
        return { ...text, text: edited, edited: true, runsLong: [...edited].length > limit };
      }) as unknown as Prisma.InputJsonValue;
      // The exported MP4 drew the words as they were; it goes, and the
      // language is exported again from the editor. Not while a remake waits
      // in review: its MP4 is the kept version's, which this edit is not of.
      if (row.videoKey && row.made === null) data.videoKey = null;
    }

    const written = await prisma.videoLanguage.updateMany({
      where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
      data,
    });
    if (written.count === 0) throw new LanguageMovedError();
    // Row first, file after, so a row never names a file that is gone.
    if (data.videoKey === null && row.videoKey) {
      const previous = row.videoKey;
      await prisma.videoAsset
        .deleteMany({ where: { projectId: row.projectId, key: previous } })
        .then(() => storage.delete(previous))
        .catch((error: Error) => {
          request.log.warn({ err: error, key: previous }, "could not delete a language's outdated export");
        });
    }

    const saved = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
    return { language: toLanguageView(saved, source.fingerprint) };
  });

  /**
   * Voices a language: a reviewed script is approved and voiced, or a ready
   * language's edited long lines are voiced again.
   */
  app.post("/api/projects/:id/languages/:code/voice", async (request, reply) => {
    const asked = oneLanguageRequest(request);
    const project = await requireProject(asked.id);
    const { id, source, row, outOfDate } = await oneLanguage(project, asked.code, asked.version);
    if (outOfDate) {
      // Revoicing included: it is voiced over the picture the English now has,
      // which an out-of-date language was not made for, so it could never succeed.
      throw new AppError("The English changed; update this language instead", 409, "out_of_date");
    }

    let next: { status: LanguageStatus; payload: Record<string, unknown> };
    if (row.status === "review") {
      next = { status: "voicing", payload: { languageId: row.id } };
    } else if (row.status === "ready") {
      const lines = storedLines(row.lines);
      const lineIds = lines.filter((line) => line.edited).map((line) => line.id);
      if (lineIds.length === 0) throw new AppError("No line has been changed", 409, "nothing_to_revoice");
      // The edited flags stay until the worker has voiced those lines, so a
      // revoice that does not finish can be asked for again. A second request
      // meanwhile is refused by the status, which is no longer ready.
      next = { status: "revoicing", payload: { languageId: row.id, lineIds, revoice: true } };
    } else {
      throw new AppError("This language cannot be voiced now", 409, "not_voiceable");
    }

    await prisma.$transaction(async (tx) => {
      const job = await tx.job.create({
        data: {
          projectId: id,
          type: "language_voice",
          payload: next.payload as Prisma.InputJsonValue,
          maxAttempts: 1,
        },
      });
      // One conditional write: a double click finds the status already moved,
      // and its job is rolled back with it.
      const moved = await tx.videoLanguage.updateMany({
        where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
        data: {
          status: next.status,
          jobId: job.id,
          error: null,
        },
      });
      if (moved.count === 0) throw new LanguageMovedError();
    });
    // Written in a transaction, not through enqueue: say so, so a stopped worker wakes.
    jobQueue.announce();

    const saved = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
    return reply.code(202).send({ language: toLanguageView(saved, source.fingerprint) });
  });

  /**
   * Makes an out-of-date language again from the English as it now is.
   * Nothing is redone until the customer asks here.
   *
   * Also raises a current voice language to the whole video: it is made again
   * as the whole video, words on screen included. Lowering one that is
   * current, or leaving it as it is, is not an update.
   */
  app.post("/api/projects/:id/languages/:code/update", async (request, reply) => {
    const body = z
      .object({ review: z.boolean().default(true), depth: z.enum(["voice", "video"]).optional() })
      .parse(request.body ?? {});
    const asked = oneLanguageRequest(request);
    const project = await requireProject(asked.id);
    const { id, source, language, row, outOfDate } = await oneLanguage(project, asked.code, asked.version);
    if (IN_PROGRESS.includes(row.status)) {
      throw new AppError("This language is being made; wait for it to finish", 409, "in_progress");
    }
    const depth = depthFrom(source, language, body.depth ?? depthOf(row.depth));
    const raised = depthOf(row.depth) === "voice" && depth === "video";
    if (!outOfDate && !raised) throw new AppError("This language is up to date", 409, "not_out_of_date");
    requireMakeable(source);

    await prisma.$transaction(async (tx) => {
      const job = await tx.job.create({
        data: {
          projectId: id,
          type: "translate",
          payload: { languageId: row.id, review: body.review, depth } as Prisma.InputJsonValue,
          maxAttempts: 1,
        },
      });
      const moved = await tx.videoLanguage.updateMany({
        where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
        data: {
          status: "translating",
          jobId: job.id,
          // Its words on screen are kept: the worker translates them afresh and keeps an edit whose English is unchanged.
          ...(deferDepth(row) ? {} : { depth }),
          sourceFingerprint: source.fingerprint,
          lines: [] as Prisma.InputJsonValue,
          error: null,
          // The version it had, kept until the new voice lands (`restoreMade`).
          ...keepMade(row),
        },
      });
      if (moved.count === 0) throw new LanguageMovedError();
    });
    // Written in a transaction, not through enqueue: say so, so a stopped worker wakes.
    jobQueue.announce();

    const saved = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
    return reply.code(202).send({ language: toLanguageView(saved, source.fingerprint) });
  });

  /**
   * Discards a language waiting on the customer — a script in review — or
   * one that failed. Nothing else: a language being made is the worker's
   * until it settles.
   *
   * A language that was made before and is being made again keeps what it
   * was: discarding its update returns it to ready as the version it had —
   * its voiced lines, words on screen, depth and fingerprint (`restoreMade`) —
   * with its files. Every other language is removed with its files' rows, and
   * then its files, best effort (a file left behind is an orphan in a folder
   * nothing names). One conditional write on the status and the time it was
   * read, so an approval or a remake racing this one wins or loses whole.
   */
  app.delete("/api/projects/:id/languages/:code", async (request) => {
    const asked = oneLanguageRequest(request);
    const project = await requireProject(asked.id);
    const { id, source, row } = await oneLanguage(project, asked.code, asked.version);
    if (row.status !== "review" && row.status !== "failed") {
      throw new AppError("Only a script in review or a failed language can be discarded", 409, "not_discardable");
    }
    const guard = { id: row.id, status: row.status, updatedAt: row.updatedAt };

    if (languageIsMade(row)) {
      const kept = await prisma.videoLanguage.updateMany({
        where: guard,
        data: { ...restoreMade(row.made), status: "ready", error: null },
      });
      if (kept.count === 0) throw new LanguageMovedError();
      const saved = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      return { language: toLanguageView(saved, source.fingerprint) };
    }

    const folder = { projectId: id, key: { startsWith: `${languageKeyPrefix(row.id)}/` } };
    const keys = await prisma.$transaction(async (tx) => {
      const removed = await tx.videoLanguage.deleteMany({ where: guard });
      if (removed.count === 0) throw new LanguageMovedError();
      const files = await tx.videoAsset.findMany({ where: folder, select: { key: true } });
      await tx.videoAsset.deleteMany({ where: folder });
      return files.map((file) => file.key);
    });
    // Rows first, files after, so a row never names a file that is gone.
    for (const key of keys) {
      await storage.delete(key).catch((error: Error) => {
        request.log.warn({ err: error, key }, "could not delete a discarded language's file");
      });
    }
    return { language: null };
  });

  /**
   * Every ready language's files as one zip. The
   * page uses the signed link below instead; this stays for API clients.
   */
  app.get("/api/projects/:id/languages/download.zip", async (request, reply) => {
    const id = projectId(request.params);
    const { version } = versionQuery.parse(request.query ?? {});
    const project = await requireProject(id);
    return sendLanguagesZip(request, reply, project, version);
  });

  /**
   * A link to the zip that works for a few minutes, so the
   * browser can navigate to it and save it as it streams rather than the page
   * holding the whole archive. Issued only when there is something in the
   * project's languages to download.
   */
  app.get("/api/projects/:id/languages/download-link", async (request) => {
    const id = projectId(request.params);
    const { version } = versionQuery.parse(request.query ?? {});
    const project = await requireProject(id);
    const source = await loadSource(project, version);
    const ready = (await languagesOf(id, source)).some((row) => row.status === "ready" || row.status === "revoicing");
    if (!ready) throw new AppError("No language is ready to download", 404, "nothing_ready");
    return signZipLink(id, version);
  });

  /** The zip, by a link `download-link` issued. The signature is what authorises it. */
  app.get("/api/projects/:id/languages/signed.zip", async (request, reply) => {
    const id = projectId(request.params);
    const { version } = versionQuery.parse(request.query ?? {});
    const { expires, signature } = z
      .object({ expires: z.string().optional(), signature: z.string().optional() })
      .parse(request.query ?? {});
    if (!verifyZipLink(id, version, expires, signature)) {
      throw new AppError("This download link has expired. Ask for the download again.", 403, "invalid_link");
    }
    const project = await prisma.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundError("Project");
    return sendLanguagesZip(request, reply, project, version);
  });
}

/**
 * Every ready language's files as one zip, streamed: each file is read from
 * storage and passed into the archive as it arrives, stored rather than
 * compressed (video and audio are compressed already), and the reading
 * waits whenever the browser falls behind. Nothing holds the whole archive.
 */
async function sendLanguagesZip(
  request: FastifyRequest,
  reply: FastifyReply,
  project: { id: string; kind: string; name: string },
  version: string | undefined,
) {
  const id = project.id;
  const source = await loadSource(project, version);
  // A language being revoiced still has the files it was ready with.
  const rows = (await languagesOf(id, source)).filter((row) => row.status === "ready" || row.status === "revoicing");

  const entries: { name: string; key: string }[] = [];
  const names = new Set<string>();
  for (const row of rows) {
    const language = languageByCode(row.language);
    if (!language) continue;
    for (const [field, extension] of Object.entries(FILE_EXTENSIONS) as [keyof typeof FILE_EXTENSIONS, string][]) {
      const key = row[field];
      if (!key || !(await storage.exists(key))) continue;
      entries.push({ name: uniqueName(languageFilename(project.name, language, extension), names), key });
    }
  }
  if (entries.length === 0) throw new AppError("No language is ready to download", 404, "nothing_ready");

  const out = new PassThrough();
  const zip = new Zip((error, chunk, final) => {
    if (error) return void out.destroy(error);
    out.write(chunk);
    if (final) out.end();
  });
  /** Resolves when the browser has caught up, or has gone. */
  const caughtUp = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        out.off("drain", done);
        out.off("close", done);
        resolve();
      };
      out.once("drain", done);
      out.once("close", done);
    });

  const produce = async () => {
    for (const entry of entries) {
      const file = new ZipPassThrough(entry.name);
      zip.add(file);
      const stream = (await storage.download(entry.key)) as Readable;
      for await (const chunk of stream) {
        if (out.destroyed) return void stream.destroy();
        file.push(chunk as Uint8Array);
        if (out.writableNeedDrain) await caughtUp();
      }
      file.push(new Uint8Array(0), true);
    }
    zip.end();
  };
  produce().catch((error: Error) => {
    request.log.error({ err: error, projectId: id }, "could not finish a languages zip");
    out.destroy(error);
  });

  const stem = source.versionNumber
    ? `${project.name}-v${source.versionNumber}-languages`
    : `${project.name}-languages`;
  const filename = downloadFilename(stem, "zip");
  return reply
    .header("content-type", "application/zip")
    .header("content-disposition", contentDisposition(filename))
    .header("cache-control", "private, no-store")
    .send(out);
}
