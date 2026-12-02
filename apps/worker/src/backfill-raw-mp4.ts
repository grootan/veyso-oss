import { pathToFileURL } from "node:url";
import { prisma } from "@veyso/database";
import { createStorage } from "@veyso/media";
import { buildOpenableCopy, needsOpenableCopy } from "./pipeline.js";

/**
 * One-off: the MP4 for "Download raw recording" for recordings processed
 * before processing made one. A new recording gets its copy as it is
 * processed; this covers the ones that already were.
 *
 * Run on a worker machine, which has ffmpeg and the bucket:
 *
 *   fly ssh console -a veyso-worker -C "sh -c 'cd /app && pnpm exec tsx apps/worker/src/backfill-raw-mp4.ts'"
 *
 * That lists what it would convert. Add `--apply` to convert them, one at a
 * time. Safe to run again: a recording that already has its MP4 is skipped.
 */

/** Recordings that need an MP4 and have none, skipping projects mid-processing (that run makes its own). */
export async function recordingsWithoutMp4() {
  const sources = await prisma.videoAsset.findMany({
    where: {
      kind: "source",
      project: { status: { not: "processing" }, assets: { none: { kind: "original" } } },
    },
    select: { key: true, filename: true, sizeBytes: true, project: { select: { id: true, name: true } } },
    orderBy: { createdAt: "asc" },
  });
  return sources.filter((source) => needsOpenableCopy(source.filename));
}

async function main(apply: boolean): Promise<void> {
  const pending = await recordingsWithoutMp4();
  console.info(`${pending.length} recording(s) without an MP4${apply ? "" : " (dry run; add --apply to convert)"}`);

  const storage = createStorage();
  let made = 0;
  for (const [index, source] of pending.entries()) {
    const label = `[${index + 1}/${pending.length}] ${source.project.id} "${source.project.name}" ${source.filename} (${(Number(source.sizeBytes) / 1048576).toFixed(1)} MB)`;
    if (!apply) {
      console.info(label);
      continue;
    }
    console.info(`${label} …`);
    try {
      const path = await storage.resolvePath(source.key);
      await buildOpenableCopy(source.project.id, source.project.name, source, path, storage);
    } catch (error) {
      // The recording's file is gone or unreadable; the next one still runs.
      console.warn(`  skipped: ${(error as Error).message}`);
      continue;
    }
    const done = await prisma.videoAsset.count({ where: { projectId: source.project.id, kind: "original" } });
    if (done > 0) made += 1;
    console.info(done > 0 ? "  done" : "  failed (see the warning above)");
  }
  if (apply) console.info(`Made ${made} of ${pending.length}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.includes("--apply"))
    .then(() => prisma.$disconnect())
    .then(() => process.exit(0))
    .catch(async (error) => {
      console.error(error);
      await prisma.$disconnect();
      process.exit(1);
    });
}
