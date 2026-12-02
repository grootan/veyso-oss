// Run from the repo root (dry run; add --apply to delete):
//   pnpm exec tsx --env-file-if-exists=.env apps/api/scripts/prune-launch-renders.mts [--apply]
import { prisma } from "@veyso/database";
import { createStorage } from "@veyso/media";
import { languageRowKeys, pruneKeep } from "../src/prune-renders.js";

/**
 * Launch videos used to add a render on every regeneration and never remove
 * one. Versions now own their files; this removes the ones no version points
 * at. Dry run unless --apply is given, so it can be read before it deletes.
 *
 * Deliberately cautious, because a wrong delete loses a customer's video:
 *  - a project with a version still `making` is skipped, since its new render
 *    may exist before the version points at it;
 *  - a project with no versions at all is skipped and listed, since that means
 *    the backfill missed it and every render would look orphaned;
 *  - anything created in the last hour is left alone;
 *  - a language's files are never touched: its video is a `render` too, kept
 *    in its own `lang-<id>/` folder, and no version names it.
 */
const apply = process.argv.includes("--apply");
const graceMs = 60 * 60 * 1000;
const cutoff = new Date(Date.now() - graceMs);

const versions = await prisma.launchVersion.findMany({
  where: { project: { kind: "launch" } },
  select: { projectId: true, status: true, videoKey: true, thumbnailKey: true },
});
const owned = new Set(
  versions.flatMap((version) => [version.videoKey, version.thumbnailKey]).filter((key): key is string => Boolean(key)),
);
const busy = new Set(versions.filter((v) => v.status === "making").map((v) => v.projectId));
const withVersions = new Set(versions.map((v) => v.projectId));

const assets = await prisma.videoAsset.findMany({
  where: { kind: { in: ["render", "thumbnail"] }, project: { kind: "launch" } },
  select: { id: true, projectId: true, kind: true, key: true, sizeBytes: true, createdAt: true },
});

const languageKeys = languageRowKeys(
  await prisma.videoLanguage.findMany({
    select: { videoKey: true, audioKey: true, vttKey: true, srtKey: true, scriptKey: true },
  }),
);
const context = { versionKeys: owned, languageKeys, withVersions, making: busy, cutoff };

const skippedNoVersions = new Set<string>();
const skippedMaking = new Set<string>();
let recent = 0;
let languages = 0;
const orphans = assets.filter((asset) => {
  const keep = pruneKeep(asset, context);
  if (keep === "no_versions") skippedNoVersions.add(asset.projectId);
  if (keep === "making") skippedMaking.add(asset.projectId);
  if (keep === "recent") recent += 1;
  if (keep === "language") languages += 1;
  return keep === null;
});

for (const projectId of skippedNoVersions) console.info(`skipped: no versions ${projectId}`);
for (const projectId of skippedMaking) console.info(`skipped: version being made ${projectId}`);
if (recent > 0) console.info(`skipped: ${recent} file(s) created in the last hour`);
if (languages > 0) console.info(`skipped: ${languages} language file(s)`);

let bytes = 0n;
const storage = createStorage();
for (const asset of orphans) {
  bytes += asset.sizeBytes;
  console.info(
    `${apply ? "delete" : "would delete"} ${asset.projectId} ${asset.kind} ${asset.key} ${asset.sizeBytes} bytes`,
  );
  if (apply) {
    // The row first: if this fails nothing points at a missing file. A file
    // left behind is only wasted space; a row pointing at nothing is a broken
    // download.
    await prisma.videoAsset.delete({ where: { id: asset.id } });
    await storage.delete(asset.key).catch(() => undefined);
  }
}
console.info(
  `${apply ? "deleted" : "would delete"} ${orphans.length} file(s), ${(Number(bytes) / 1e6).toFixed(1)} MB` +
    ` (skipped ${skippedNoVersions.size} project(s) with no versions, ${skippedMaking.size} being made)` +
    `${apply ? "" : " - dry run, run with --apply to delete"}`,
);
await prisma.$disconnect();
