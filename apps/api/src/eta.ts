import {
  EMPTY_TYPICAL,
  estimateRemaining,
  jobLabel,
  languageByCode,
  typicalSecondsFor,
  type Eta,
  type Typical,
} from "@veyso/core";
import { prisma, typicalDurations } from "@veyso/database";

/**
 * Time left, for the views that carry a running job.
 *
 * The typical durations are a median over finished jobs and change slowly, so
 * one read in ten minutes per API process is plenty. The raw estimate goes out
 * as it is: two API machines answer alternate polls, so any smoothing here would
 * make the number jump between them. The screen smooths it.
 */
const KEEP_MS = 10 * 60_000;
let cached: { at: number; value: Typical } | null = null;
/** The read under way, shared, so every poll that lands at expiry waits on one query instead of each running its own. */
let reading: Promise<Typical> | null = null;

export async function typicalNow(now = Date.now()): Promise<Typical> {
  if (cached && now - cached.at < KEEP_MS) return cached.value;
  reading ??= typicalDurations()
    .then((value) => {
      cached = { at: now, value };
      return value;
    })
    // An estimate from the last good read, or the fallback table, is better than a feed that fails.
    .catch(() => cached?.value ?? EMPTY_TYPICAL)
    .finally(() => {
      reading = null;
    });
  return reading;
}

export function forgetTypical(): void {
  cached = null;
  reading = null;
}

export interface TimedJob {
  type: string;
  status: string;
  progress: number;
  startedAt: Date | null;
  updatedAt: Date;
  lockedAt: Date | null;
  payload?: unknown;
}

const isRunning = (status: string) => status === "queued" || status === "processing";

export function etaOf(job: TimedJob, typical: Typical, videoSeconds: number | null, now = Date.now()): Eta {
  if (!isRunning(job.status)) return { kind: "unknown" };
  const eta = estimateRemaining({
    progress: job.progress,
    startedAt: job.startedAt?.getTime() ?? null,
    lastProgressAt: (job.lockedAt ?? job.updatedAt).getTime(),
    now,
    typicalSeconds: typicalSecondsFor(job.type, typical, videoSeconds),
  });
  // A translation that is not stopping for a check goes straight on to be
  // voiced, and "a minute left" followed by two more would be a broken promise.
  const review = (job.payload as { review?: unknown } | null | undefined)?.review === true;
  if (job.type === "translate" && !review && (eta.kind === "estimate" || eta.kind === "typical")) {
    return { ...eta, seconds: eta.seconds + (typicalSecondsFor("language_voice", typical, null) ?? 0) };
  }
  return eta;
}

/**
 * Time left on one of a project's jobs that scales with its video. A finished
 * job has none, and asking costs it no history read or asset lookup.
 */
export async function projectJobEta(job: TimedJob, projectId: string): Promise<Eta> {
  if (!isRunning(job.status)) return { kind: "unknown" };
  const [typical, lengths] = await Promise.all([typicalNow(), videoSecondsOf([projectId])]);
  return etaOf(job, typical, lengths.get(projectId) ?? null);
}

export async function videoSecondsOf(projectIds: string[]): Promise<Map<string, number>> {
  if (projectIds.length === 0) return new Map();
  const assets = await prisma.videoAsset.findMany({
    where: { projectId: { in: projectIds }, kind: "source", durationSeconds: { gt: 0 } },
    orderBy: { createdAt: "asc" },
    select: { projectId: true, durationSeconds: true },
  });
  // Ascending, so the newest asset of each project is the one left in the map.
  return new Map(assets.map((asset) => [asset.projectId, asset.durationSeconds as number]));
}

/**
 * What each job is, in the words the jobs menu shows: the step, and for a
 * language or a later launch version, which one — "German · Voicing the
 * script", "Making v2 · Rendering the film".
 */
export async function describeJobs(
  jobs: { id: string; type: string; step: string | null; payload: unknown }[],
): Promise<Map<string, string | null>> {
  const languageIds = jobs.flatMap((job) => {
    const id = (job.payload as { languageId?: unknown } | null)?.languageId;
    return (job.type === "translate" || job.type === "language_voice") && typeof id === "string" ? [id] : [];
  });
  const launchIds = jobs.filter((job) => job.type === "launch").map((job) => job.id);
  const [languages, versions] = await Promise.all([
    languageIds.length
      ? prisma.videoLanguage.findMany({ where: { id: { in: languageIds } }, select: { id: true, language: true } })
      : [],
    launchIds.length
      ? prisma.launchVersion.findMany({ where: { jobId: { in: launchIds } }, select: { jobId: true, number: true } })
      : [],
  ]);
  const languageOf = new Map(languages.map((row) => [row.id, languageByCode(row.language)?.name ?? row.language]));
  const versionOf = new Map(versions.map((row) => [row.jobId, row.number]));
  return new Map(
    jobs.map((job) => {
      const words = jobLabel(job.type, job.step);
      if (!words) return [job.id, null];
      const languageId = (job.payload as { languageId?: unknown } | null)?.languageId;
      const language = typeof languageId === "string" ? languageOf.get(languageId) : undefined;
      if (language) return [job.id, `${language} · ${words}`];
      const number = versionOf.get(job.id);
      if (number !== undefined && number > 1) return [job.id, `Making v${number} · ${words}`];
      return [job.id, words];
    }),
  );
}
