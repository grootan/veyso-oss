import { fileURLToPath } from "node:url";
import { prisma } from "@veyso/database";
import { createStorage } from "@veyso/media";

// Run from the repo root (dry run; add --apply to change anything):
//   pnpm exec tsx --env-file-if-exists=.env apps/api/scripts/detach-old-language-videos.mts [--apply]

/**
 * Product demo languages made before languages moved into the editor kept the
 * MP4 the worker made then: the English picture, captions and all left out,
 * with the language's voice laid over it. The Export page shows that file as
 * exported, so it is downloaded and shared as if it were the language's video.
 *
 * Which ones they are is in the files themselves, not in a date to type: the
 * old worker stored the MP4 in the same job as the subtitles, just before
 * them. A browser export is uploaded after the language is made, so after its
 * subtitles — and a remake clears the MP4 when its new voice lands — so an MP4
 * no newer than its .vtt is the worker's. Those are detached and their files
 * removed, so the language reads "Not exported" until it is exported properly.
 * Launch films are left alone: the worker still makes theirs. The voice,
 * subtitles and script are kept. Dry run unless `apply` is given.
 */
export async function detachOldLanguageVideos({ apply }: { apply: boolean }): Promise<{ detached: string[] }> {
  const languages = await prisma.videoLanguage.findMany({
    where: { launchVersionId: null, videoKey: { not: null } },
    select: { id: true, projectId: true, language: true, videoKey: true, vttKey: true },
  });
  const storage = createStorage();
  const detached: string[] = [];
  const madeAt = async (key: string | null) =>
    key
      ? ((await prisma.videoAsset.findFirst({ where: { key }, select: { createdAt: true } }))?.createdAt ?? null)
      : null;

  for (const language of languages) {
    const key = language.videoKey!;
    const label = `${language.projectId} ${language.language} ${key}`;
    const [video, subtitles] = await Promise.all([madeAt(key), madeAt(language.vttKey)]);
    if (!video || !subtitles) {
      console.info(`skip ${label}: no record of when ${video ? "its subtitles were" : "it was"} made`);
      continue;
    }
    if (video > subtitles) continue; // a browser export
    console.info(`${apply ? "detach" : "would detach"} ${label} (made ${video.toISOString()})`);
    if (apply) {
      // Only if it still points at this file: an export landing meanwhile is kept.
      const { count } = await prisma.videoLanguage.updateMany({
        where: { id: language.id, videoKey: key },
        data: { videoKey: null },
      });
      if (count === 0) {
        console.info(`skip ${label}: exported again meanwhile`);
        continue;
      }
      await prisma.videoAsset
        .deleteMany({ where: { key } })
        .catch((error: unknown) => console.warn(`could not remove the asset row of ${label}: ${String(error)}`));
      await storage
        .delete(key)
        .catch((error: unknown) => console.warn(`could not remove the file of ${label}: ${String(error)}`));
    }
    detached.push(key);
  }
  console.info(
    `${apply ? "detached" : "would detach"} ${detached.length} language video(s)` +
      `${apply ? "" : " - dry run, run with --apply to change them"}`,
  );
  return { detached };
}

// Only when run as a script, not when the test imports it.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await detachOldLanguageVideos({ apply: process.argv.includes("--apply") });
  await prisma.$disconnect();
}
