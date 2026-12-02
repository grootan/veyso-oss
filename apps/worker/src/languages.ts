import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  AppError,
  GENERIC_LANGUAGE_ERROR,
  ProviderError,
  REVOICE_ERROR,
  cuesFromLines,
  depthFor,
  failedUpdate,
  keepTermsFor,
  languageByCode,
  languageFilename,
  languageKeyPrefix,
  launchFingerprint,
  launchSourceLines,
  launchVersionTimeline,
  lineBudget,
  briefTextSlots,
  launchBriefSchema,
  readTexts,
  restoredFields,
  screenTextMaximum,
  screenTexts,
  spokenText,
  textLimit,
  timedLines,
  timelineDuration,
  toSrt,
  toWebVtt,
  type Alignment,
  type LanguageDepth,
  type ScreenText,
  type SourceLine,
  type StorageProvider,
  type Timeline,
  type TranslatedText,
  keepsScreenMarks,
  readScreenWords,
  type ScreenWord,
} from "@veyso/core";
import {
  demoVoiceIds,
  loadDemoSource,
  prisma,
  readBrandKit,
  resolveProviderSettings,
  type Job,
  Prisma,
} from "@veyso/database";
import {
  createStorage,
  mixAudioTracks,
  probeMedia,
  replaceAudio,
  runFfmpeg,
  speedFor,
  speedUpAudio,
  tempDir,
  type MixTrack,
} from "@veyso/media";
import {
  AnthropicTranslationProvider,
  ElevenLabsVoiceProvider,
  type TranslateInput,
  type TranslatedLine,
  type TranslatedScreenText,
} from "@veyso/providers";
import { briefSectionsFor, drawTranslatedPicture, type DrawPicture } from "./launch-picture.js";
import { withHeartbeat } from "./heartbeat.js";
import { recordUsage } from "./persist.js";

/**
 * A finished video in another language, made in two jobs.
 *
 * `translate` reads the English as it now is, has it translated line by line
 * — with, for a product demo's whole-video language, the words Veyso draws on
 * screen in the same call — and either stops for the customer to check the
 * script or hands straight on to `language_voice`. `language_voice` speaks each
 * line, fits it to its time, lays the lines on the video's clock, writes the
 * voice track, the subtitles and the script, and marks the language ready.
 *
 * A product demo's picture in another language is rendered by the browser
 * export from the language's timeline, as the English is: the worker no longer
 * reads a narration-free master or writes a demo language's MP4. A launch
 * film's language is still put on its version's MP4 here.
 *
 * Every status this file writes is guarded on the row still being in the
 * status this job was given and still naming this job. A row that has gone
 * (its launch version was pruned) or moved on (a newer request took it) is
 * nothing to do: no status is written, and nothing the job
 * made is kept.
 */

type Report = (step: string, progress: number) => Promise<boolean>;

/**
 * How often a language job says it is still alive while no step reports
 * progress. A long ffmpeg mux or a slow model call can outlast the API's stale
 * window (fifteen minutes) between two reports, and a job that looks dead is
 * cancelled and its language settled failed under a live worker. Capped like a
 * launch film's (`HEARTBEAT_MAX_MS`), so a wedged job still goes quiet.
 */
export const LANGUAGE_HEARTBEAT_MS = 60_000;

/** What the translation provider is asked to do; a fake in the tests. */
export interface Translator {
  translate(input: TranslateInput): Promise<{ lines: TranslatedLine[]; texts: TranslatedScreenText[] }>;
}

/** Speech with timings; a fake in the tests. */
export interface TimedVoice {
  generateTimedSpeech(input: {
    text: string;
    voiceId?: string;
    languageCode: string;
    model: string;
    signal?: AbortSignal;
  }): Promise<{ audio: Uint8Array; alignment: Alignment | null }>;
}

/** What the jobs reach outside the database through, so the tests can pass fakes. */
export interface LanguageDeps {
  translator: (projectId: string) => Promise<Translator>;
  voice: (projectId: string) => Promise<TimedVoice>;
  storage: () => StorageProvider;
  /** Draws a launch film's picture again in another language; see `launch-picture.ts`. */
  drawPicture: DrawPicture;
}

export const defaultLanguageDeps: LanguageDeps = {
  translator: async (projectId) => {
    const settings = await resolveProviderSettings(projectId);
    return new AnthropicTranslationProvider(settings.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY ?? "");
  },
  voice: async (projectId) => {
    const settings = await resolveProviderSettings(projectId);
    // The deployment's narrator is the fallback for a line with no voice of its own.
    return new ElevenLabsVoiceProvider(
      settings.elevenLabsApiKey ?? "",
      settings.elevenLabsVoiceId?.trim() || undefined,
    );
  },
  storage: createStorage,
  drawPicture: drawTranslatedPicture,
};

/** One line as a language stores it. Fields this file does not know are kept, so nothing the API adds is lost. */
export interface LanguageLine {
  [field: string]: unknown;
  id: string;
  english: string;
  text: string;
  budget: number;
  startAt: number;
  seconds: number;
  runsLong: boolean;
  /** Changed by the customer since it was last voiced; a revoice speaks only these. */
  edited: boolean;
  /** The narrator the English line was spoken by. */
  voiceId?: string;
  /** The line as voiced and fitted to its time, once it has been. */
  clipKey?: string;
  clipSeconds?: number;
  speed?: number;
  /** Timings on the fitted clip's own clock. */
  alignment?: Alignment | null;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string");
const isNumbers = (value: unknown): value is number[] => Array.isArray(value) && value.every(isNumber);

function readAlignment(value: unknown): Alignment | null {
  const a = value as Partial<Alignment> | null;
  if (!a || !isStrings(a.characters) || !isNumbers(a.starts) || !isNumbers(a.ends)) return null;
  return { characters: a.characters, starts: a.starts, ends: a.ends };
}

/** The stored lines that can be read, in order. An entry without an id or its English is left out. */
export function readLines(value: unknown): LanguageLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): LanguageLine[] => {
    const raw = entry as Record<string, unknown> | null;
    if (!raw || typeof raw.id !== "string" || typeof raw.english !== "string") return [];
    const optionalString = (field: string) => (typeof raw[field] === "string" ? (raw[field] as string) : undefined);
    const optionalNumber = (field: string) => (isNumber(raw[field]) ? (raw[field] as number) : undefined);
    return [
      {
        ...raw,
        id: raw.id,
        english: raw.english,
        text: typeof raw.text === "string" ? raw.text : "",
        budget: optionalNumber("budget") ?? 0,
        startAt: optionalNumber("startAt") ?? 0,
        seconds: optionalNumber("seconds") ?? 0,
        runsLong: raw.runsLong === true,
        edited: raw.edited === true,
        voiceId: optionalString("voiceId"),
        clipKey: optionalString("clipKey"),
        clipSeconds: optionalNumber("clipSeconds"),
        speed: optionalNumber("speed"),
        alignment: readAlignment(raw.alignment),
      },
    ];
  });
}

/**
 * What a language job is given: the language, for a revoice the lines to
 * speak again, and for a made language translated again the depth it is to
 * be made at (`depth`). That depth is written only when the translation
 * lands, so an update that does not finish leaves the language at the depth
 * its files were made at.
 */
function readPayload(value: unknown): {
  languageId: string;
  review: boolean;
  lineIds: string[];
  revoice: boolean;
  depth: LanguageDepth | null;
} | null {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw.languageId !== "string") return null;
  return {
    languageId: raw.languageId,
    review: raw.review === true,
    lineIds: isStrings(raw.lineIds) ? raw.lineIds : [],
    revoice: raw.revoice === true,
    depth: raw.depth === "video" || raw.depth === "voice" ? raw.depth : null,
  };
}

/**
 * A reason written for the customer, by this file. Only these, and the
 * provider messages below, ever reach a language's row: anything else may
 * carry a server path, ffmpeg's output or the name of a setting.
 */
export class LanguageError extends AppError {}

/** What the media stage says, whatever ffmpeg said: its output stays in the log. */
export const MEDIA_ERROR = "The audio could not be put together.";

/** What a translation says when the model left out a piece of the text on screen. */
export const MISSING_TEXT_ERROR = "The translation did not keep every piece of text on screen";

/** What a revoice says when the English changed under it and it can never succeed. */
export const STALE_REVOICE_ERROR = "The English changed; update this language instead";

/**
 * Provider messages known to be safe to show: fixed text, no paths, no
 * settings. Any other provider message — one quoting a provider's own reply,
 * or naming a key that is not configured — is shown as the generic message.
 */
const CUSTOMER_SAFE: readonly RegExp[] = [
  /^Anthropic rate limit reached$/,
  /^Could not reach the Anthropic API$/,
  /^Anthropic request failed( \(\d{3}\))?$/,
  /^The model declined to translate this script$/,
  /^The translation could not be read$/,
  /^The translation did not keep every line$/,
  /^The translation did not keep every text$/,
  /^Could not reach ElevenLabs$/,
  /^ElevenLabs returned empty audio$/,
  /^ElevenLabs returned an unreadable response$/,
  /^Cannot synthesise empty text$/,
];

/** What a customer is told when a language could not be made: our own words, never a path, a setting or a stack. */
export function customerError(error: unknown): string {
  if (error instanceof LanguageError) return error.message;
  if (error instanceof ProviderError && CUSTOMER_SAFE.some((safe) => safe.test(error.message))) return error.message;
  return GENERIC_LANGUAGE_ERROR;
}

/**
 * Runs one ffmpeg step. A failure is logged as it was and reported as
 * `MEDIA_ERROR`, because ffmpeg's own words name files on this machine.
 */
async function media<T>(what: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    console.error(`[languages] ${what} failed: ${(error as Error).message}`);
    throw new LanguageError(MEDIA_ERROR, 500, "media_failed");
  }
}

/** Usage is accounting: a write that fails is logged and never fails the language. */
function noteUsage(projectId: string, usage: Parameters<typeof recordUsage>[1]): Promise<void> {
  return recordUsage(projectId, usage).catch((error: unknown) =>
    console.warn(`[languages] could not record ${usage.provider} usage: ${(error as Error).message}`),
  );
}

/**
 * A clip's timings on the finished clip's clock: played `speed` times faster,
 * so every time is divided by it, and cut at `limit` seconds when the clip
 * ran past its time, so no character is timed after the sound has stopped.
 * Clamped rather than dropped: a subtitle never loses words.
 */
export function fitAlignment(
  alignment: Alignment | null | undefined,
  speed: number,
  limit: number | null,
): Alignment | null {
  if (!alignment || alignment.characters.length === 0) return null;
  const rate = Number.isFinite(speed) && speed > 0 ? speed : 1;
  const clamp = (t: number) => {
    const scaled = Math.max(0, t / rate);
    return limit !== null && limit > 0 ? Math.min(scaled, limit) : scaled;
  };
  return {
    characters: [...alignment.characters],
    starts: alignment.starts.map(clamp),
    ends: alignment.ends.map(clamp),
  };
}

/** Each voiced line as a track in the mix, at its line's start, at full volume. */
export function voiceTracks(lines: readonly LanguageLine[], pathOf: (key: string) => string): MixTrack[] {
  return lines
    .filter((line) => line.clipKey)
    .map((line) => ({
      path: pathOf(line.clipKey!),
      startAt: line.startAt,
      duration: line.clipSeconds ?? line.seconds,
      trimStart: 0,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
    }));
}

/** The script as a file: one translated line per paragraph, as it is spoken. */
export function scriptText(lines: readonly LanguageLine[]): string {
  return `${lines
    .map((line) => spokenText(line.text))
    .filter(Boolean)
    .join("\n\n")}\n`;
}

/** Where a language's row stands at the start of a job, if this job is still the one it waits for. */
async function ownRow(job: Job, statuses: readonly string[]) {
  const payload = readPayload(job.payload);
  if (!payload) return null;
  const row = await prisma.videoLanguage.findUnique({ where: { id: payload.languageId } });
  if (!row || row.jobId !== job.id || !statuses.includes(row.status)) return null;
  return { row, payload };
}

/**
 * Marks a language this job could not make. Only while the row is still this
 * job's: one that has gone or moved on is left to whoever has it now. A
 * revoice that fails leaves a ready language ready, with its old files
 * and its edited lines still flagged, saying the change was not voiced. A
 * remake of a made language that fails — its translation or its voice —
 * leaves it ready as the version it had when the remake began (`failedUpdate`):
 * its voiced lines, words on screen, depth and fingerprint, with its files.
 */
async function settleFailure(
  job: Job,
  row: { id: string; videoKey: string | null; audioKey: string | null; made: unknown },
  status: string,
  error: unknown,
): Promise<void> {
  const stale = error instanceof LanguageError && error.code === "stale_master";
  const kept = failedUpdate({ status, videoKey: row.videoKey, audioKey: row.audioKey, made: row.made });
  const data: Prisma.VideoLanguageUpdateManyMutationInput =
    status === "revoicing"
      ? { status: "ready", error: stale ? STALE_REVOICE_ERROR : REVOICE_ERROR }
      : kept
        ? { status: "ready", error: kept.error, ...restoreMade(row.made) }
        : { status: "failed", error: customerError(error) };
  await prisma.videoLanguage
    .updateMany({ where: { id: row.id, jobId: job.id, status }, data })
    .catch((written: unknown) =>
      console.error(`[languages] ${row.id} could not be marked ${data.status}: ${(written as Error).message}`),
    );
}

/**
 * The fields that put a made language back as the version it kept: its
 * voiced lines, words on screen, depth and fingerprint; and the record
 * let go. A row with no record only gets a fingerprint that matches nothing.
 */
function restoreMade(made: unknown): Prisma.VideoLanguageUpdateManyMutationInput {
  const { lines, texts, ...rest } = restoredFields(made);
  return {
    ...rest,
    ...(lines ? { lines: lines as Prisma.InputJsonValue } : {}),
    ...(texts ? { texts: texts as Prisma.InputJsonValue } : {}),
    made: Prisma.DbNull,
  };
}

/* ------------------------------------------------------------------------- */
/* translate                                                                  */
/* ------------------------------------------------------------------------- */

/** The English to translate, as it is now, and what it fingerprints to. */
async function readSource(
  row: { projectId: string; launchVersionId: string | null },
  project: { name: string; kind: string },
): Promise<{
  lines: SourceLine[];
  fingerprint: string;
  productName: string;
  voiceIds: Record<string, string>;
  /** A product demo's timeline, whose words on screen a whole-video language translates; null for a launch film. */
  timeline: Timeline | null;
  /** A launch film's page or brief, whose words on screen a whole-video language translates; null when it was not kept. */
  page: LaunchPage | null;
}> {
  if (row.launchVersionId) {
    const version = await prisma.launchVersion.findUnique({ where: { id: row.launchVersionId } });
    if (!version || version.status !== "ready" || !version.videoKey || !version.durationSeconds) {
      throw new LanguageError("This version of the video is not finished", 409, "version_not_ready");
    }
    // The name the film was made for, which is what the script says.
    const made = await prisma.job.findUnique({ where: { id: version.jobId }, select: { payload: true, result: true } });
    const named = (made?.payload as { name?: unknown } | null)?.name;
    return {
      lines: launchSourceLines(version.script ?? "", version.durationSeconds, launchVersionTimeline(made?.result)),
      fingerprint: launchFingerprint(version),
      productName: typeof named === "string" && named.trim() ? named.trim() : project.name,
      voiceIds: {},
      timeline: null,
      page:
        version.pageKey && (version.pageKind === "page" || version.pageKind === "brief")
          ? { key: version.pageKey, kind: version.pageKind, texts: readScreenWords(version.screenTexts) }
          : null,
    };
  }
  const demo = await loadDemoSource(row.projectId);
  if (!demo) throw new LanguageError("Finish editing the video first", 409, "no_timeline");
  return {
    lines: demo.lines,
    fingerprint: demo.fingerprint,
    productName: project.name,
    voiceIds: await demoVoiceIds(row.projectId, demo.timeline),
    timeline: demo.timeline,
    page: null,
  };
}

/** A launch film's kept page or brief, and — for a page — the words read off its screen. */
type LaunchPage = { key: string; kind: "page" | "brief"; texts: ScreenWord[] | null };

/**
 * A launch film's words on screen, as a whole-video language translates them:
 * a page's as they were read off the screen (`page:<n>`), a brief's by field.
 */
async function launchScreenTexts(
  storage: StorageProvider,
  page: LaunchPage,
  language: NonNullable<ReturnType<typeof languageByCode>>,
): Promise<ScreenText[]> {
  const slots =
    page.kind === "page"
      ? (page.texts ?? []).map((word, index) => ({ id: `page:${index}`, english: word.text }))
      : briefTextSlots(
          launchBriefSchema.parse(JSON.parse(await readFile(await storage.resolvePath(page.key), "utf8"))),
        );
  const max = screenTextMaximum({ id: "page", kind: "card" });
  return slots.map((slot) => ({
    id: slot.id,
    kind: "card",
    english: slot.english,
    limit: textLimit(slot.english, language, max),
  }));
}

export async function runTranslateJob(
  job: Job,
  report: Report,
  deps: LanguageDeps = defaultLanguageDeps,
): Promise<string | null> {
  return withHeartbeat(report, LANGUAGE_HEARTBEAT_MS, (tracked) => translateLanguage(job, tracked, deps));
}

async function translateLanguage(job: Job, report: Report, deps: LanguageDeps): Promise<string | null> {
  const own = await ownRow(job, ["translating"]);
  if (!own) return "This language is no longer waiting for this translation.";
  const { row, payload } = own;

  try {
    const language = languageByCode(row.language);
    if (!language) throw new LanguageError(`"${row.language}" is not a language Veyso speaks`, 400, "invalid_language");
    const project = await prisma.project.findUnique({
      where: { id: row.projectId },
      select: { name: true, kind: true, keepTerms: true },
    });
    if (!project) return "The project is gone.";

    await report("translating", 0.05);
    const source = await readSource(row, project);
    if (source.lines.length === 0) {
      throw new LanguageError("This video has no narration to translate", 409, "no_narration");
    }

    // The words on screen are translated for a whole-video language: a product
    // demo's cards and callouts, or a launch film's page. A launch film whose
    // page was not kept (made before it was) is voice and subtitles.
    const asked = payload.depth ?? (row.depth === "video" ? "video" : "voice");
    const offered = (source.timeline || source.page) && asked === "video" ? depthFor(language, "video") : "voice";
    const wanted: ScreenText[] =
      offered !== "video"
        ? []
        : source.timeline
          ? screenTexts(source.timeline, language)
          : source.page
            ? await launchScreenTexts(deps.storage(), source.page, language)
            : [];
    // A launch film with no words on screen has nothing to draw again: its
    // picture is the English one, so it is voice and subtitles.
    const depth = offered === "video" && !source.timeline && wanted.length === 0 ? "voice" : offered;
    const keepAsIs = keepTermsFor(
      Array.isArray(project.keepTerms)
        ? project.keepTerms.filter((one): one is string => typeof one === "string")
        : null,
      source.lines.map((line) => line.english).join(" "),
      source.productName,
    );

    const usage: Promise<void>[] = [];
    const translator = await deps.translator(row.projectId);
    const translated = await translator
      .translate({
        language,
        productName: source.productName,
        keepAsIs: [...new Set([...keepAsIs, project.name.trim()].filter(Boolean))],
        lines: source.lines.map((line) => ({ id: line.id, english: line.english, seconds: line.seconds })),
        texts: wanted,
        onUsage: (spent) => {
          const inputTokens = spent.inputTokens ?? 0;
          const outputTokens = spent.outputTokens ?? 0;
          usage.push(
            noteUsage(row.projectId, {
              provider: "anthropic",
              kind: "script",
              operation: "translation",
              jobId: job.id,
              model: spent.model,
              quantity: inputTokens + outputTokens,
              unit: "tokens",
              inputTokens,
              outputTokens,
            }),
          );
        },
      })
      .finally(() => Promise.all(usage));

    const textOf = new Map(translated.lines.map((line) => [line.id, line.text]));
    const lines: LanguageLine[] = source.lines.map((line) => ({
      id: line.id,
      english: line.english,
      // As it is to be said: a pause marker the model kept is not a word.
      text: spokenText(textOf.get(line.id) ?? ""),
      budget: lineBudget(line.seconds, language),
      startAt: line.startAt,
      seconds: line.seconds,
      runsLong: false,
      edited: false,
      ...(source.voiceIds[line.id] ? { voiceId: source.voiceIds[line.id] } : {}),
    }));
    // A text the customer edited keeps its edit while its English is unchanged.
    // A translation past its limit is kept and flagged; only past what its
    // field can hold is it cut, so the editor can always save it.
    const previous = readTexts(row.texts);
    const translatedTexts = new Map(translated.texts.map((one) => [one.id, one]));
    const texts: TranslatedText[] = wanted.map((piece) => {
      const kept = previous.find((one) => one.id === piece.id && one.edited && one.english === piece.english);
      if (kept) return kept;
      const got = translatedTexts.get(piece.id);
      if (!got) throw new LanguageError(MISSING_TEXT_ERROR, 502, "missing_screen_text");
      const text = [...got.text].slice(0, screenTextMaximum(piece)).join("");
      return {
        id: piece.id,
        kind: piece.kind,
        english: piece.english,
        // A page's text that lost a number or a tag its place needs stays in English rather than drawing wrong.
        text: piece.id.startsWith("page:") && !keepsScreenMarks(piece.english, text) ? piece.english : text,
        edited: false,
        runsLong: got.runsLong === true,
      };
    });
    await report("translated", 0.9);

    // Re-stamped from the English this job read, so a language made from
    // English that changed after it was asked for is not shown out of date.
    const translatedFields = {
      lines: lines as unknown as Prisma.InputJsonValue,
      texts: texts as unknown as Prisma.InputJsonValue,
      depth,
      sourceFingerprint: source.fingerprint,
    };
    const guard = { id: row.id, status: "translating", jobId: job.id };

    if (payload.review) {
      const { count } = await prisma.videoLanguage.updateMany({
        where: guard,
        data: { ...translatedFields, status: "review", error: null },
      });
      return count > 0 ? `Translated into ${language.name}; waiting for review.` : "This language moved on meanwhile.";
    }

    // Straight on to voicing: the next job and the status that waits for it
    // are written together, or neither is.
    const moved = await prisma
      .$transaction(async (tx) => {
        const next = await tx.job.create({
          data: {
            projectId: row.projectId,
            type: "language_voice",
            payload: { languageId: row.id } as Prisma.InputJsonValue,
            maxAttempts: 1,
          },
        });
        const { count } = await tx.videoLanguage.updateMany({
          where: guard,
          data: { ...translatedFields, status: "voicing", jobId: next.id, error: null },
        });
        if (count === 0) throw new RowMoved();
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof RowMoved) return false;
        throw error;
      });
    return moved ? `Translated into ${language.name}; voicing next.` : "This language moved on meanwhile.";
  } catch (error) {
    await settleFailure(job, row, "translating", error);
    throw error;
  }
}

/** Said on a whole-video language whose picture could not be drawn again: it is voice and subtitles. */
export const PICTURE_KEPT_ENGLISH =
  "The words on screen couldn't be translated this time, so the picture stays in English, with the new voice and subtitles.";

/** The row was gone or no longer this job's when the job came to write it. */
class RowMoved extends Error {
  constructor() {
    super("The language moved on");
  }
}

/* ------------------------------------------------------------------------- */
/* language_voice                                                             */
/* ------------------------------------------------------------------------- */

/** A launch film's picture a language is voiced over, refused when it is not the one the language was made from. */
async function launchVideoFor(row: { launchVersionId: string; sourceFingerprint: string }): Promise<{
  videoKey: string;
  page: LaunchPage | null;
  templateId: string | null;
  /** A brief's sections as the English voice placed them; undefined for the brief's own. */
  sections: Parameters<DrawPicture>[0]["sections"];
}> {
  const version = await prisma.launchVersion.findUnique({ where: { id: row.launchVersionId } });
  if (!version || version.status !== "ready" || !version.videoKey) {
    throw new LanguageError("This version of the video is not finished", 409, "version_not_ready");
  }
  if (launchFingerprint(version) !== row.sourceFingerprint) {
    throw new LanguageError("The video changed since this language was translated; update it", 409, "stale_master");
  }
  return {
    videoKey: version.videoKey,
    page:
      version.pageKey && (version.pageKind === "page" || version.pageKind === "brief")
        ? { key: version.pageKey, kind: version.pageKind, texts: readScreenWords(version.screenTexts) }
        : null,
    templateId: version.templateId,
    sections:
      version.pageKind === "brief" && version.durationSeconds
        ? briefSectionsFor(
            (await prisma.job.findUnique({ where: { id: version.jobId }, select: { result: true } }))?.result,
            version.durationSeconds,
          )
        : undefined,
  };
}

const CONTENT_TYPES = {
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  vtt: "text/vtt; charset=utf-8",
  srt: "application/x-subrip; charset=utf-8",
  txt: "text/plain; charset=utf-8",
} as const;

export async function runLanguageVoiceJob(
  job: Job,
  report: Report,
  deps: LanguageDeps = defaultLanguageDeps,
): Promise<string | null> {
  return withHeartbeat(report, LANGUAGE_HEARTBEAT_MS, (tracked) => voiceLanguage(job, tracked, deps));
}

async function voiceLanguage(job: Job, report: Report, deps: LanguageDeps): Promise<string | null> {
  const own = await ownRow(job, ["voicing", "revoicing"]);
  if (!own) return "This language is no longer waiting for this voice.";
  const { row, payload } = own;
  // Free when either says so: the status the API set, or the job it made.
  const revoice = row.status === "revoicing" || payload.revoice === true;

  const storage = deps.storage();
  const dir = await tempDir();
  /** Every file this job stored, with its row, so a job that loses the row can take them back. */
  const made: string[] = [];
  /** Set once the row names this job's files; a failure after that is not the language's. */
  let landed = false;
  try {
    const language = languageByCode(row.language);
    if (!language) throw new LanguageError(`"${row.language}" is not a language Veyso speaks`, 400, "invalid_language");
    const project = await prisma.project.findUnique({
      where: { id: row.projectId },
      select: { name: true },
    });
    if (!project) return "The project is gone.";

    // A launch film's language is put on its version's MP4, which must still be
    // the one it was made from. A product demo's needs no picture here: its
    // MP4 is the browser export's, from the language's timeline.
    const launchVersionId = row.launchVersionId;
    const picture = launchVersionId
      ? await (async () => {
          const film = await launchVideoFor({ launchVersionId, sourceFingerprint: row.sourceFingerprint });
          const path = await storage.resolvePath(film.videoKey);
          const probed = await media("reading the video", () => probeMedia(path));
          if (!(probed.durationSeconds > 0))
            throw new LanguageError("The video could not be read", 500, "unreadable_master");
          return {
            path,
            durationSeconds: probed.durationSeconds,
            page: film.page,
            templateId: film.templateId,
            sections: film.sections,
          };
        })()
      : null;

    const lines = readLines(row.lines);
    if (lines.length === 0) throw new LanguageError("This language has no lines to voice", 409, "no_lines");
    const asked = new Set(payload.lineIds);
    // A revoice speaks the lines it was asked for, and any line that somehow
    // has no clip yet; everything else keeps the voice it has.
    const toVoice = lines.filter((line) => spokenText(line.text) && (!revoice || asked.has(line.id) || !line.clipKey));
    const voiced = new Set(toVoice.map((line) => line.id));
    const brandVoice = row.launchVersionId ? (await readBrandKit()).voiceId?.trim() || undefined : undefined;

    const prefix = languageKeyPrefix(row.id);
    const store = async (
      filename: string,
      source: string | Uint8Array,
      kind: "render" | "voice" | "subtitle" | "script",
      contentType: string,
      durationSeconds: number | null = null,
    ) => {
      const stored = await storage.upload({ filename, source, contentType, prefix });
      made.push(stored.key);
      await prisma.videoAsset.create({
        data: {
          projectId: row.projectId,
          key: stored.key,
          filename,
          mimeType: contentType,
          sizeBytes: BigInt(stored.sizeBytes),
          durationSeconds,
          kind,
        },
      });
      return stored.key;
    };

    const voice = toVoice.length > 0 ? await deps.voice(row.projectId) : null;
    const next: LanguageLine[] = [];
    let done = 0;
    for (const line of lines) {
      if (!voiced.has(line.id) || !voice) {
        next.push(line);
        continue;
      }
      // The words without any inline pause marker an edit put in: a marker is
      // not spoken, and the subtitles are timed on exactly what was.
      const words = spokenText(line.text);
      const spoken = await voice.generateTimedSpeech({
        text: words,
        voiceId: line.voiceId ?? brandVoice,
        languageCode: language.code,
        model: language.voiceModel,
      });
      await noteUsage(row.projectId, {
        provider: "elevenlabs",
        kind: "voice",
        // A language's voice is part of what "translation" costs, not the English narration.
        operation: "translation",
        jobId: job.id,
        model: language.voiceModel,
        quantity: words.length,
        unit: "characters",
      });

      const raw = join(dir, `raw-${done}.mp3`);
      await writeFile(raw, spoken.audio);
      const clip = (await media("reading a voiced line", () => probeMedia(raw))).durationSeconds;
      const { speed, runsLong } = speedFor(clip, line.seconds);
      // Cut at its time only when it still overruns at the fastest it may be
      // played, as the English is; a line with no time at all is left whole.
      const cut = runsLong && line.seconds > 0 ? line.seconds : null;
      const faster = speed > 1 ? join(dir, `fast-${done}.mp3`) : raw;
      if (faster !== raw) await media("speeding up a line", () => speedUpAudio(raw, faster, speed));
      const fitted = cut !== null ? join(dir, `cut-${done}.mp3`) : faster;
      if (cut !== null) {
        await media("cutting a long line", () => runFfmpeg(["-y", "-i", faster, "-t", cut.toFixed(3), fitted]));
      }
      const clipSeconds = cut ?? clip / speed;
      const clipKey = await store(`${language.code}-${line.id}.mp3`, fitted, "voice", CONTENT_TYPES.mp3, clipSeconds);
      next.push({
        ...line,
        clipKey,
        clipSeconds,
        speed,
        alignment: fitAlignment(spoken.alignment, speed, cut),
        runsLong,
        edited: false,
      });
      done += 1;
      await report("voicing", 0.05 + 0.65 * (done / toVoice.length));
    }

    if (!next.some((line) => line.clipKey))
      throw new LanguageError("This language has no lines to voice", 409, "no_lines");
    const paths = new Map<string, string>();
    for (const line of next) if (line.clipKey) paths.set(line.clipKey, await storage.resolvePath(line.clipKey));
    // Only the voice: a launch film's only sound is its English narration,
    // which this replaces, and a demo's recording sound and music are mixed
    // under it by the browser export, as the English's are.
    const mix = voiceTracks(next, (key) => paths.get(key)!);
    const total = picture ? picture.durationSeconds : await demoSeconds(row.projectId, next);
    await report("mixing", 0.75);
    const audioPath = join(dir, "voice.mp3");
    if (!picture) {
      // Silence the length of the video under the voice, so a demo's track
      // runs from its first frame to its last, as the picture it goes under.
      const silence = join(dir, "silence.mp3");
      await media("making the silence", () =>
        runFfmpeg(["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", total.toFixed(3), silence]),
      );
      mix.unshift({ path: silence, startAt: 0, duration: total, trimStart: 0, volume: 1, fadeIn: 0, fadeOut: 0 });
    }
    await media("mixing the voice", () => mixAudioTracks(mix, audioPath, total));
    const videoPath = join(dir, "video.mp4");
    const fileName = (extension: keyof typeof CONTENT_TYPES) => languageFilename(project.name, language, extension);
    /** The voice, stored before the picture when the picture is drawn to it. */
    let storedAudio: string | null = null;
    /** Why a whole-video language kept the English picture, when it had to. */
    let keptEnglish: string | null = null;
    const translatedTexts = readTexts(row.texts);
    const wholeVideo = picture !== null && row.depth === "video";
    if (wholeVideo && revoice && row.videoKey) {
      // A free revoice of the whole video: the new voice on the picture this
      // language already has. Its words on screen do not change once it is
      // ready, so there is nothing to draw again.
      const drawn = await storage.resolvePath(row.videoKey);
      await media("putting the voice on the picture", () => replaceAudio(drawn, audioPath, videoPath));
    } else if (wholeVideo && picture.page && translatedTexts.length > 0) {
      // The whole video: the film drawn again with its words in this
      // language, to this language's voice. Anything that stops it leaves the
      // English picture under the voice, with subtitles.
      storedAudio = await store(fileName("mp3"), audioPath, "voice", CONTENT_TYPES.mp3, total);
      if (!(await report("drawing", 0.78))) {
        await discard(storage, row.projectId, made);
        return "This job was stopped before the picture was drawn; nothing was kept.";
      }
      try {
        const page = picture.page;
        await deps.drawPicture({
          kind: page.kind,
          content: await readFile(await storage.resolvePath(page.key), "utf8"),
          templateId: picture.templateId,
          screenTexts: page.texts ?? [],
          texts: new Map(translatedTexts.map((one) => [one.id, one.text])),
          narrationKey: storedAudio,
          durationSeconds: picture.durationSeconds,
          sections: picture.sections,
          outputPath: videoPath,
          storage,
        });
      } catch (error) {
        console.warn(
          `[languages] ${language.name} of ${row.projectId}: the picture could not be translated: ${(error as Error).message}`,
        );
        // A revoice never downgrades what was made: it fails, and the language keeps what it had.
        if (revoice) throw error;
        keptEnglish = PICTURE_KEPT_ENGLISH;
        await media("putting the voice on the picture", () => replaceAudio(picture.path, audioPath, videoPath));
      }
    } else if (picture) {
      // A whole-video language with nothing to draw from keeps the English
      // picture; on a voicing it is said so.
      if (wholeVideo && !revoice) keptEnglish = PICTURE_KEPT_ENGLISH;
      await media("putting the voice on the picture", () => replaceAudio(picture.path, audioPath, videoPath));
    }

    const cues = cuesFromLines(timedLines(next));
    const name = (extension: keyof typeof CONTENT_TYPES) => languageFilename(project.name, language, extension);
    await report("storing", 0.9);
    // A demo's MP4 is the browser's export of the language's timeline. What
    // it shows has changed now — new voice, new lines — so it is cleared and
    // removed below with the rest of what this replaced; the language is
    // exported again from the editor.
    const keys = {
      ...(picture
        ? { videoKey: await store(name("mp4"), videoPath, "render", CONTENT_TYPES.mp4, picture.durationSeconds) }
        : {}),
      audioKey: storedAudio ?? (await store(name("mp3"), audioPath, "voice", CONTENT_TYPES.mp3, total)),
      vttKey: await store(name("vtt"), new TextEncoder().encode(toWebVtt(cues)), "subtitle", CONTENT_TYPES.vtt),
      srtKey: await store(name("srt"), new TextEncoder().encode(toSrt(cues)), "subtitle", CONTENT_TYPES.srt),
      scriptKey: await store(name("txt"), new TextEncoder().encode(scriptText(next)), "script", CONTENT_TYPES.txt),
    };

    // The files, written while the row is still this job's: a row pruned or
    // moved on meanwhile keeps none of this.
    const guard = { id: row.id, status: row.status, jobId: job.id };
    const { count } = await prisma.videoLanguage.updateMany({
      where: guard,
      data: {
        ...keys,
        ...(picture ? {} : { videoKey: null }),
        lines: next as unknown as Prisma.InputJsonValue,
        error: keptEnglish,
        ...(keptEnglish && !revoice ? { depth: "voice" } : {}),
        // The new voice is what the language is now: the version a remake
        // kept to go back to is let go with it.
        made: Prisma.DbNull,
      },
    });
    if (count === 0) {
      await discard(storage, row.projectId, made);
      return "This language moved on meanwhile; nothing was kept.";
    }
    // From here the language is made: nothing below may mark it failed.
    landed = true;

    await markReady(guard, `${language.name} of ${row.projectId}`);
    // A demo's old export is not kept: it showed the voice this replaced. One
    // outside the language's folder (none is written there now) goes too.
    await removeReplaced(storage, row.projectId, prefix, [...Object.values(keys), ...linesKeys(next)]);
    if (!picture && row.videoKey && !row.videoKey.startsWith(`${prefix}/`)) {
      await discard(storage, row.projectId, [row.videoKey]);
    }

    const long = next.filter((line) => line.runsLong).length;
    return `${language.name} is ready${long > 0 ? `; ${long} line${long === 1 ? "" : "s"} run${long === 1 ? "s" : ""} long` : ""}.`;
  } catch (error) {
    if (!landed) await settleFailure(job, row, row.status, error);
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * The last write, once the files are in place.
 * Tried twice, and never thrown: a language that has landed must not be
 * reported failed over one lost write. If both fail it is logged loudly, and
 * the row still names its files.
 */
async function markReady(guard: { id: string; status: string; jobId: string }, what: string): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await prisma.videoLanguage.updateMany({ where: guard, data: { status: "ready" } });
      return;
    } catch (error) {
      if (attempt === 2) console.error(`[languages] COULD NOT MARK ${what} ready: ${(error as Error).message}`);
    }
  }
}

/**
 * How long a product demo runs: its timeline's length, so the voice track sits
 * on the video's clock. Without a timeline that reads, to the end of the last
 * voiced line.
 */
async function demoSeconds(projectId: string, lines: readonly LanguageLine[]): Promise<number> {
  const demo = await loadDemoSource(projectId);
  if (demo) return timelineDuration(demo.timeline);
  return Math.max(
    0,
    ...lines.filter((line) => line.clipKey).map((line) => line.startAt + (line.clipSeconds ?? line.seconds)),
  );
}

function linesKeys(lines: readonly LanguageLine[]): string[] {
  return lines.flatMap((line) => (line.clipKey ? [line.clipKey] : []));
}

/** Takes back what a job stored for a language that is no longer its: rows first, then files. */
async function discard(storage: StorageProvider, projectId: string, keys: string[]): Promise<void> {
  try {
    await prisma.videoAsset.deleteMany({ where: { projectId, key: { in: keys } } });
    await Promise.all(keys.map((key) => storage.delete(key).catch(() => undefined)));
  } catch (error) {
    console.warn(`[languages] could not remove files of a language that moved on: ${(error as Error).message}`);
  }
}

/**
 * Removes the language's files the new ones replaced — the previous video,
 * subtitles and script, voiced lines that were spoken again, and anything a
 * job that did not finish left in the language's folder. After the row names
 * the new files, so a row never names one that is gone. Best effort: a file
 * left behind is an orphan in a folder the next run sweeps again.
 */
async function removeReplaced(
  storage: StorageProvider,
  projectId: string,
  prefix: string,
  keep: string[],
): Promise<void> {
  try {
    const old = await prisma.videoAsset.findMany({
      where: { projectId, key: { startsWith: `${prefix}/`, notIn: keep } },
      select: { key: true },
    });
    if (old.length === 0) return;
    const keys = old.map((one) => one.key);
    await prisma.videoAsset.deleteMany({ where: { projectId, key: { in: keys } } });
    await Promise.all(keys.map((key) => storage.delete(key).catch(() => undefined)));
  } catch (error) {
    console.warn(`[languages] could not remove replaced language files: ${(error as Error).message}`);
  }
}
