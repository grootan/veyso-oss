import { spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@veyso/database";

/** Stored files go to a folder of their own, set before storage is made. */
const folders = vi.hoisted(() => {
  const base = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/veyso-raw-backfill-${Date.now()}`;
  process.env.LOCAL_STORAGE_PATH = `${base}/storage`;
  return { base };
});

const { createStorage } = await import("@veyso/media");
const { recordingsWithoutMp4 } = await import("../apps/worker/src/backfill-raw-mp4.js");
const { buildOpenableCopy } = await import("../apps/worker/src/pipeline.js");

const reachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const projects: string[] = [];
afterAll(async () => {
  if (reachable) {
    await prisma.project.deleteMany({ where: { id: { in: projects } } });
  }
  await rm(folders.base, { recursive: true, force: true });
});

async function project(name: string, filename: string, status: "ready" | "processing" = "ready") {
  const row = await prisma.project.create({ data: { name, status } });
  projects.push(row.id);
  const key = `source/${randomUUID()}-${filename}`;
  await prisma.videoAsset.create({
    data: { projectId: row.id, key, filename, mimeType: "video/webm", sizeBytes: BigInt(1), kind: "source" },
  });
  return { id: row.id, key };
}

/** Recordings processed before the MP4 existed get one, once. */
describe.skipIf(!reachable)("backfilling the raw recording MP4", () => {
  it("lists only WebM-like recordings with no MP4, and not one mid-processing", async () => {
    const webm = await project("Old demo", "recording-1.webm");
    const mov = await project("A mov", "Screen.mov");
    const busy = await project("Busy", "recording-2.webm", "processing");
    const done = await project("Done", "recording-3.webm");
    await prisma.videoAsset.create({
      data: {
        projectId: done.id,
        key: `original/${randomUUID()}.mp4`,
        filename: "Done-raw-recording.mp4",
        mimeType: "video/mp4",
        sizeBytes: BigInt(1),
        kind: "original",
      },
    });

    const ids = (await recordingsWithoutMp4()).map((one) => one.project.id);
    expect(ids).toContain(webm.id);
    expect(ids).not.toContain(mov.id);
    expect(ids).not.toContain(busy.id);
    expect(ids).not.toContain(done.id);
  });

  it.skipIf(!hasFfmpeg)("makes the MP4, named after the project, and is then done with it", async () => {
    const storage = createStorage();
    const dir = join(folders.base, "clips");
    await mkdir(dir, { recursive: true });
    const clip = join(dir, "recording.webm");
    spawnSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=30:duration=1",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      clip,
    ]);
    const { key } = await storage.upload({ filename: "recording.webm", source: clip, prefix: "source" });
    const row = await prisma.project.create({ data: { name: "Café tour", status: "ready" } });
    projects.push(row.id);
    await prisma.videoAsset.create({
      data: {
        projectId: row.id,
        key,
        filename: "recording.webm",
        mimeType: "video/webm",
        sizeBytes: BigInt(1),
        kind: "source",
      },
    });

    await buildOpenableCopy(row.id, row.name, { filename: "recording.webm" }, await storage.resolvePath(key), storage);

    const copy = await prisma.videoAsset.findFirst({ where: { projectId: row.id, kind: "original" } });
    expect(copy).toMatchObject({ filename: "Cafe-tour-raw-recording.mp4", mimeType: "video/mp4", width: 320 });
    expect(await storage.exists(copy!.key)).toBe(true);
    expect((await recordingsWithoutMp4()).map((one) => one.project.id)).not.toContain(row.id);
  });
});
