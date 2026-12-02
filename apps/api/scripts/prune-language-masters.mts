// Run from the repo root (dry run; add --apply to delete):
//   pnpm exec tsx --env-file-if-exists=.env apps/api/scripts/prune-language-masters.mts [--apply]
import { fileURLToPath } from "node:url";
import { prisma } from "@veyso/database";
import { createStorage } from "@veyso/media";

/**
 * Product demos used to keep a narration-free "master" video (a `VideoAsset`
 * of kind `master`) for languages to be made from. Languages now render in the
 * browser, so nothing reads a master. This removes them, rows and files.
 * Dry run unless `apply` is given, so it can be read before it deletes.
 */
export async function pruneLanguageMasters({ apply }: { apply: boolean }): Promise<{ removed: string[] }> {
  const masters = await prisma.videoAsset.findMany({
    where: { kind: "master" },
    select: { id: true, projectId: true, key: true, sizeBytes: true },
  });
  const storage = createStorage();
  const removed: string[] = [];
  let bytes = 0n;
  for (const asset of masters) {
    bytes += asset.sizeBytes;
    console.info(
      `${apply ? "delete" : "would delete"} ${asset.projectId} master ${asset.key} ${asset.sizeBytes} bytes`,
    );
    if (apply) {
      // The row first: if this fails nothing points at a missing file. A file
      // left behind is only wasted space.
      await prisma.videoAsset.delete({ where: { id: asset.id } });
      await storage.delete(asset.key).catch(() => undefined);
    }
    removed.push(asset.key);
  }
  console.info(
    `${apply ? "deleted" : "would delete"} ${removed.length} master(s), ${(Number(bytes) / 1e6).toFixed(1)} MB` +
      `${apply ? "" : " - dry run, run with --apply to delete"}`,
  );
  return { removed };
}

// Only when run as a script, not when the test imports it.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await pruneLanguageMasters({ apply: process.argv.includes("--apply") });
  await prisma.$disconnect();
}
