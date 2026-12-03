import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@veyso/database";

/** Stored files go to a folder of their own, set before storage is made. */
const folders = vi.hoisted(() => {
  const base = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/veyso-prune-masters-${Date.now()}`;
  process.env.LOCAL_STORAGE_PATH = `${base}/storage`;
  return { base };
});

const { createStorage } = await import("@veyso/media");
const { pruneLanguageMasters } = await import("../apps/api/scripts/prune-language-masters.mjs");

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("removing stored language masters", () => {
  const storage = createStorage();
  const projectIds: string[] = [];

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await rm(folders.base, { recursive: true, force: true });
  });

  it("lists the master on a dry run, and deletes it, and only it, with apply", async () => {
    const scratch = await mkdtemp(join(folders.base.replace(/\/[^/]+$/, ""), "veyso-prune-src-"));
    try {
      const project = await prisma.project.create({ data: { name: "Acme demo", kind: "demo", status: "completed" } });
      projectIds.push(project.id);
      const file = async (name: string, prefix: string) => {
        const path = join(scratch, name);
        await writeFile(path, "bytes");
        const { key } = await storage.upload({ filename: name, source: path, prefix });
        return key;
      };
      const masterKey = await file("master.mp4", "master-abc123");
      const renderKey = await file("render.mp4", "renders/p");
      const asset = (key: string, kind: "master" | "render") => ({
        projectId: project.id,
        key,
        filename: key.split("/").pop() ?? key,
        mimeType: "video/mp4",
        sizeBytes: 5n,
        kind,
      });
      const master = await prisma.videoAsset.create({ data: asset(masterKey, "master") });
      await prisma.videoAsset.create({ data: asset(renderKey, "render") });

      const dry = await pruneLanguageMasters({ apply: false });
      expect(dry.removed).toContain(masterKey);
      expect(dry.removed).not.toContain(renderKey);
      expect(await prisma.videoAsset.findUnique({ where: { id: master.id } })).not.toBeNull();
      expect(await storage.exists(masterKey)).toBe(true);

      const done = await pruneLanguageMasters({ apply: true });
      expect(done.removed).toContain(masterKey);
      expect(await prisma.videoAsset.findUnique({ where: { id: master.id } })).toBeNull();
      expect(await storage.exists(masterKey)).toBe(false);
      expect(await prisma.videoAsset.count({ where: { projectId: project.id, kind: "render" } })).toBe(1);
      expect(await storage.exists(renderKey)).toBe(true);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
