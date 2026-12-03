/**
 * Which launch renders `scripts/prune-launch-renders.mts` may delete, as a
 * pure decision so it can be tested without a database or a bucket.
 *
 * A language's video is stored as a `render` too, under its own `lang-<id>/`
 * folder, and no launch version names it. Without the language checks every
 * translated film would look orphaned and be deleted.
 */

/** What the script knows when it looks at one file. */
export interface PruneContext {
  /** Keys a launch version names: its film and its thumbnail. */
  versionKeys: ReadonlySet<string>;
  /** Keys a language names: its video, audio, subtitles and script. */
  languageKeys: ReadonlySet<string>;
  /** Projects with at least one version. */
  withVersions: ReadonlySet<string>;
  /** Projects with a version being made. */
  making: ReadonlySet<string>;
  /** Anything created after this is left alone. */
  cutoff: Date;
}

/** Why a file is kept, or null when nothing points at it and it may go. */
export type PruneKeep = "version" | "language" | "no_versions" | "making" | "recent";

/** A key in a language's own folder (`languageKeyPrefix`), whatever names it or not. */
export function isLanguageKey(key: string): boolean {
  return /(^|\/)lang-[0-9a-fA-F]+\//.test(key);
}

/** Every key a language row names. */
export function languageRowKeys(
  rows: readonly {
    videoKey: string | null;
    audioKey: string | null;
    vttKey: string | null;
    srtKey: string | null;
    scriptKey: string | null;
  }[],
): Set<string> {
  return new Set(
    rows
      .flatMap((row) => [row.videoKey, row.audioKey, row.vttKey, row.srtKey, row.scriptKey])
      .filter((key): key is string => Boolean(key)),
  );
}

/** Whether this file must be kept, and why; null when it is an orphan the script may delete. */
export function pruneKeep(
  asset: { projectId: string; key: string; createdAt: Date },
  context: PruneContext,
): PruneKeep | null {
  if (context.versionKeys.has(asset.key)) return "version";
  if (context.languageKeys.has(asset.key) || isLanguageKey(asset.key)) return "language";
  if (!context.withVersions.has(asset.projectId)) return "no_versions";
  if (context.making.has(asset.projectId)) return "making";
  if (asset.createdAt > context.cutoff) return "recent";
  return null;
}
