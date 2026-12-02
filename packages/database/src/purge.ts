import type { Prisma } from "@prisma/client";
import { createStorage } from "@veyso/media";
import { prisma } from "./client.js";

/**
 * Removing projects, and the files behind them.
 *
 * One implementation, because the interesting part is not the `DELETE`.
 * It is knowing every key that has to leave the bucket, and that list was wrong
 * in the one place it existed: the route collected `VideoAsset` keys and not
 * `RenderOutput` keys, so every finished MP4 anybody ever deleted is still
 * sitting in storage, paid for monthly, belonging to nobody.
 *
 * `storage.delete(key)` is the whole of the provider's vocabulary — there is no
 * prefix listing and no bulk delete — so the database is the only index of what
 * exists. Which fixes the order: read the keys, delete the rows, then delete the
 * objects. The other way round, a failure halfway leaves rows pointing at files
 * that are gone, and nothing to tell you which.
 */

export interface PurgeResult {
  projects: number;
  objects: number;
  /** Objects storage refused. The rows are gone regardless; this is the leak. */
  objectsFailed: number;
}

const EMPTY: PurgeResult = { projects: 0, objects: 0, objectsFailed: 0 };

/** Every storage key these projects own, from both tables that hold one. */
export async function storageKeysFor(projectIds: string[]): Promise<string[]> {
  if (projectIds.length === 0) return [];

  const [assets, outputs] = await Promise.all([
    prisma.videoAsset.findMany({ where: { projectId: { in: projectIds } }, select: { key: true } }),
    prisma.renderOutput.findMany({
      where: { renderJob: { projectId: { in: projectIds } } },
      select: { key: true },
    }),
  ]);

  // Deduplicated because the two tables can name the same object, and asking
  // storage to delete a key twice earns a warning about a file that was in fact
  // removed exactly as intended.
  return [...new Set([...assets.map((a) => a.key), ...outputs.map((o) => o.key)])];
}

/**
 * Deletes the matching projects and the files behind them.
 *
 * `onFailure` gets each key storage would not remove. Nothing here throws for
 * that: the rows are already gone, so failing the caller would only mean doing
 * the row deletion again on a retry, against projects that no longer exist.
 */
export async function purgeProjects(
  where: Prisma.ProjectWhereInput,
  onFailure?: (key: string, error: unknown) => void,
): Promise<PurgeResult> {
  const projects = await prisma.project.findMany({ where, select: { id: true } });
  if (projects.length === 0) return EMPTY;

  const ids = projects.map((project) => project.id);
  const keys = await storageKeysFor(ids);

  // The cascade takes Scene, VoiceAsset, Job, RenderJob and RenderOutput with it.
  await prisma.project.deleteMany({ where: { id: { in: ids } } });

  const storage = createStorage();
  let objects = 0;
  let objectsFailed = 0;
  for (const key of keys) {
    try {
      await storage.delete(key);
      objects += 1;
    } catch (error) {
      objectsFailed += 1;
      onFailure?.(key, error);
    }
  }

  return { projects: projects.length, objects, objectsFailed };
}
