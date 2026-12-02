/**
 * The rules for a launch video's versions, apart from any storage.
 *
 * A customer makes a new version by editing the script or asking in the chat.
 * The last five finished ones are kept.
 */

export const KEPT_LAUNCH_VERSIONS = 5;

export type LaunchVersionStatus = "making" | "ready" | "failed" | "removed";

/** One past the highest number ever used, so a removed version's number is never seen again. */
export function nextVersionNumber(versions: readonly { number: number }[]): number {
  return versions.reduce((highest, version) => Math.max(highest, version.number), 0) + 1;
}

/** The ready versions beyond the newest `keep`, oldest last-kept first — the ones to delete. */
export function versionsToRemove(
  versions: readonly { id: string; number: number; status: LaunchVersionStatus }[],
  keep = KEPT_LAUNCH_VERSIONS,
): string[] {
  return versions
    .filter((version) => version.status === "ready")
    .sort((a, b) => b.number - a.number)
    .slice(keep)
    .map((version) => version.id);
}

/** A version that was finished at some point: ready now, or ready once and since pruned. */
function everFinished(status: string): boolean {
  return status === "ready" || status === "removed";
}

/**
 * The failed version a first film can be tried again from, or null.
 *
 * Only while no version has ever been finished — after that every new version
 * is a revision of a finished one — and only from the newest, failed: a
 * version still being made is not over yet.
 */
export function firstFilmRetry<T extends { number: number; status: string }>(versions: readonly T[]): T | null {
  if (versions.some((version) => everFinished(version.status))) return null;
  const newest = [...versions].sort((a, b) => b.number - a.number)[0];
  return newest?.status === "failed" ? newest : null;
}
