import {
  languageKeyPrefix,
  nextVersionNumber,
  versionsToRemove,
  type LaunchVersionStatus,
  type ScreenWord,
} from "@veyso/core";
import { Prisma, prisma, type LaunchVersion } from "@veyso/database";
import { createStorage } from "@veyso/media";

/**
 * A launch video version, finished: its film attached, and the oldest beyond
 * the last five removed. Pruning runs only after a version is ready, so a
 * failed generation can never cost the customer an old version.
 *
 * Only marking the version ready may throw. Pruning is tidying: a version that
 * could not be removed this time is removed by the next one, and it must not
 * fail a job whose film already exists.
 */
export async function finishVersion(input: {
  jobId: string;
  key: string;
  thumbnailKey: string | null;
  durationSeconds: number;
  script: string | null;
  /** The page or brief the picture was drawn from, kept so a language can translate its words. */
  page?: {
    key: string;
    kind: "page" | "brief";
    templateId: string;
    screenCharacters: number;
    /** A page's words, read off the screen; null for a brief, whose words are its fields. */
    screenTexts: ScreenWord[] | null;
  } | null;
}): Promise<{ removed: number; finished: boolean }> {
  const version = await prisma.launchVersion.findUnique({ where: { jobId: input.jobId } });
  if (!version) return { removed: 0, finished: false };

  // Only a version still being made. One the API has meanwhile declared
  // failed — its job looked dead — stays failed and is not pruned around: the
  // customer was told it did not work.
  const { count } = await prisma.launchVersion.updateMany({
    where: { id: version.id, status: "making" },
    data: {
      status: "ready",
      videoKey: input.key,
      thumbnailKey: input.thumbnailKey,
      durationSeconds: input.durationSeconds,
      script: input.script,
      ...(input.page
        ? {
            pageKey: input.page.key,
            pageKind: input.page.kind,
            templateId: input.page.templateId,
            screenCharacters: input.page.screenCharacters,
            screenTexts: (input.page.screenTexts as unknown as Prisma.InputJsonValue) ?? Prisma.DbNull,
          }
        : {}),
    },
  });
  if (count === 0) return { removed: 0, finished: false };

  let removed = 0;
  try {
    const all = await prisma.launchVersion.findMany({
      where: { projectId: version.projectId },
      select: { id: true, number: true, status: true, videoKey: true, thumbnailKey: true, pageKey: true },
    });
    const doomed = new Set(versionsToRemove(all.map((row) => ({ ...row, status: row.status as LaunchVersionStatus }))));
    const storage = createStorage();

    for (const row of all.filter((one) => doomed.has(one.id))) {
      // The version's languages go with it: each is a translation of this
      // version's film, and nothing else can play or download them. Read and
      // removed in the one transaction, so a language asked for on this
      // version a moment ago cannot slip in between and outlive it.
      const keys = await prisma.$transaction(async (tx) => {
        const languages = await tx.videoLanguage.findMany({
          where: { launchVersionId: row.id },
          select: { id: true, videoKey: true, audioKey: true, vttKey: true, srtKey: true, scriptKey: true },
        });
        // Everything a language stored is in its own folder, its voiced lines included.
        const folders =
          languages.length > 0
            ? await tx.videoAsset.findMany({
                where: {
                  projectId: version.projectId,
                  OR: languages.map((one) => ({ key: { startsWith: `${languageKeyPrefix(one.id)}/` } })),
                },
                select: { key: true },
              })
            : [];
        const doomedKeys = [
          ...new Set(
            [
              row.videoKey,
              row.thumbnailKey,
              row.pageKey,
              ...languages.flatMap((one) => [one.videoKey, one.audioKey, one.vttKey, one.srtKey, one.scriptKey]),
              ...folders.map((one) => one.key),
            ].filter((key): key is string => Boolean(key)),
          ),
        ];
        // The rows first: if this fails nothing has been deleted and the version
        // is intact. Only once nothing points at the files are they removed.
        await tx.videoAsset.deleteMany({ where: { projectId: version.projectId, key: { in: doomedKeys } } });
        await tx.videoLanguage.deleteMany({ where: { launchVersionId: row.id } });
        await tx.launchVersion.update({
          where: { id: row.id },
          data: {
            status: "removed",
            removedAt: new Date(),
            videoKey: null,
            thumbnailKey: null,
            pageKey: null,
            pageKind: null,
            screenTexts: Prisma.DbNull,
          },
        });
        return doomedKeys;
      });
      removed += 1;
      // Best effort: a file that is already gone is the outcome wanted, and one
      // that could not be deleted is an orphan the cleanup script collects.
      await Promise.all(keys.map((key) => storage.delete(key).catch(() => undefined)));
    }
  } catch (error) {
    console.error(
      `[launch] ${version.projectId} could not remove old versions after v${version.number}: ${(error as Error).message}`,
    );
  }
  return { removed, finished: true };
}

/**
 * A version that could not be made. The versions before it are untouched, and
 * a project that still has a film stays usable rather than being reported as
 * failed.
 */
export async function failVersion(jobId: string, projectId: string): Promise<void> {
  await prisma.launchVersion.updateMany({ where: { jobId, status: "making" }, data: { status: "failed" } });
  // Another version being made keeps the project `processing`: this job may
  // have been declared dead and a newer one started while it ran on.
  const [making, ready] = await Promise.all([
    prisma.launchVersion.count({ where: { projectId, status: "making" } }),
    prisma.launchVersion.count({ where: { projectId, status: "ready" } }),
  ]);
  if (making > 0) return;
  await prisma.project.update({ where: { id: projectId }, data: { status: ready > 0 ? "completed" : "failed" } });
}

/**
 * A version for a launch job queued before versions existed, made when its
 * film lands so that it can be finished like any other. The next number, and
 * `making` until `finishVersion` marks it ready. Null if it could not be made;
 * the film still exists.
 */
export async function adoptLegacyJob(input: { jobId: string; projectId: string }): Promise<LaunchVersion | null> {
  try {
    // The deploy's backfill may already have given a running job its v1.
    const own = await prisma.launchVersion.findUnique({ where: { jobId: input.jobId } });
    if (own) return own;
    const existing = await prisma.launchVersion.findMany({
      where: { projectId: input.projectId },
      select: { number: true },
    });
    const number = nextVersionNumber(existing);
    return await prisma.launchVersion.create({
      data: {
        projectId: input.projectId,
        number,
        jobId: input.jobId,
        request: number === 1 ? "First version" : "Your changes",
        status: "making",
      },
    });
  } catch (error) {
    console.error(
      `[launch] ${input.projectId} could not give job ${input.jobId} a version: ${(error as Error).message}`,
    );
    return null;
  }
}
