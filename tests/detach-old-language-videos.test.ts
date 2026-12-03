import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@veyso/database";

/** Stored files go to a folder of their own, set before storage is made. */
const folders = vi.hoisted(() => {
  const base = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/veyso-detach-videos-${Date.now()}`;
  process.env.LOCAL_STORAGE_PATH = `${base}/storage`;
  return { base };
});

const { createStorage } = await import("@veyso/media");
const { detachOldLanguageVideos } = await import("../apps/api/scripts/detach-old-language-videos.mjs");

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("detaching the demo language videos the old worker made", () => {
  const storage = createStorage();
  const projectIds: string[] = [];

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await rm(folders.base, { recursive: true, force: true });
  });

  it("lists an old demo language video on a dry run, and detaches it, and only it, with apply", async () => {
    const scratch = await mkdtemp(join(folders.base.replace(/\/[^/]+$/, ""), "veyso-detach-src-"));
    try {
      const demo = await prisma.project.create({ data: { name: "Acme demo", kind: "demo", status: "completed" } });
      const launch = await prisma.project.create({
        data: { name: "Acme launch", kind: "launch", status: "completed" },
      });
      projectIds.push(demo.id, launch.id);

      const file = async (name: string, projectId: string, createdAt: Date) => {
        const path = join(scratch, name);
        await writeFile(path, "bytes");
        const { key } = await storage.upload({ filename: name, source: path, prefix: "lang-test" });
        await prisma.videoAsset.create({
          data: { projectId, key, filename: name, mimeType: "video/mp4", sizeBytes: 5n, kind: "render", createdAt },
        });
        return key;
      };
      // The old worker stored the MP4 just before the subtitles, in one job.
      const oldKey = await file("old-ar.mp4", demo.id, new Date("2026-10-13T09:00:00Z"));
      const oldVtt = await file("old-ar.vtt", demo.id, new Date("2026-10-13T09:00:02Z"));
      // A browser export is uploaded after the language, and its subtitles, are made.
      const newVtt = await file("new-de.vtt", demo.id, new Date("2026-10-13T08:00:00Z"));
      const newKey = await file("new-de.mp4", demo.id, new Date("2026-10-14T15:00:00Z"));
      // A launch film's video is the worker's still, and is left alone.
      const launchKey = await file("launch-fr.mp4", launch.id, new Date("2026-10-13T09:00:00Z"));
      const launchVtt = await file("launch-fr.vtt", launch.id, new Date("2026-10-13T09:00:02Z"));
      // No subtitles to compare with: left as it is.
      const unknownKey = await file("old-es.mp4", demo.id, new Date("2026-10-13T09:00:00Z"));

      const job = await prisma.job.create({
        data: { projectId: launch.id, type: "launch", status: "completed", payload: {}, maxAttempts: 1 },
      });
      const version = await prisma.launchVersion.create({
        data: {
          projectId: launch.id,
          number: 1,
          jobId: job.id,
          request: "First version",
          status: "ready",
        },
      });
      const language = (
        projectId: string,
        code: string,
        videoKey: string,
        vttKey: string | null,
        launchVersionId: string | null = null,
      ) =>
        prisma.videoLanguage.create({
          data: {
            projectId,
            launchVersionId,
            language: code,
            status: "ready",
            sourceFingerprint: "f",
            videoKey,
            vttKey,
            audioKey: `${code}.mp3`,
          },
        });
      const arabic = await language(demo.id, "ar", oldKey, oldVtt);
      const german = await language(demo.id, "de", newKey, newVtt);
      const french = await language(launch.id, "fr", launchKey, launchVtt, version.id);
      const spanish = await language(demo.id, "es", unknownKey, null);

      const dry = await detachOldLanguageVideos({ apply: false });
      expect(dry.detached).toContain(oldKey);
      expect(dry.detached).not.toContain(newKey);
      expect(dry.detached).not.toContain(launchKey);
      expect(dry.detached).not.toContain(unknownKey);
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: arabic.id } })).videoKey).toBe(oldKey);
      expect(await storage.exists(oldKey)).toBe(true);

      const done = await detachOldLanguageVideos({ apply: true });
      expect(done.detached).toContain(oldKey);
      // The old one reads "Not exported", its voice kept; its file and asset row are gone.
      expect(await prisma.videoLanguage.findUniqueOrThrow({ where: { id: arabic.id } })).toMatchObject({
        videoKey: null,
        audioKey: "ar.mp3",
        status: "ready",
      });
      expect(await storage.exists(oldKey)).toBe(false);
      expect(await prisma.videoAsset.count({ where: { key: oldKey } })).toBe(0);
      // A browser export and a launch film's video are untouched.
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: german.id } })).videoKey).toBe(newKey);
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: french.id } })).videoKey).toBe(launchKey);
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: spanish.id } })).videoKey).toBe(unknownKey);
      // The subtitles stay.
      expect(await storage.exists(oldVtt)).toBe(true);
      expect(await storage.exists(newKey)).toBe(true);
      expect(await storage.exists(launchKey)).toBe(true);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
