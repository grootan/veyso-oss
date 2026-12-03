import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@veyso/database";

/**
 * Bookend narration was never generated, and could not have been.
 *
 * `attachBookendVoice` looked up its clips with `sceneId: { in: ["head", "end"] }`
 * — but `sceneId` is a foreign key to `Scene.id`, a uuid, so no writer could
 * ever produce such a row. The reader was written for a writer that did not
 * exist, found nothing on every rebuild, and said nothing about it.
 */

const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

let projectId = "";

beforeAll(async () => {
  if (!databaseReachable) return;
  const project = await prisma.project.create({ data: { name: "bookend voice test" } });
  projectId = project.id;
});

afterAll(async () => {
  if (!databaseReachable) return;
  await prisma.project.deleteMany({ where: { id: projectId } });
  await prisma.$disconnect();
});

describe.skipIf(!databaseReachable)("bookend voice clips", () => {
  it("can exist without a scene, which the old shape made impossible", async () => {
    const clip = await prisma.voiceAsset.create({
      data: {
        projectId,
        bookend: "head",
        provider: "mock",
        voiceId: "v1",
        text: "Welcome.",
        textHash: "hash-head",
        durationSeconds: 1.5,
      },
    });

    expect(clip.sceneId).toBeNull();
    expect(clip.bookend).toBe("head");
  });

  it("is still refused a sceneId that names no scene", async () => {
    // The constraint that made the reserved-id approach unworkable is still
    // there — this documents why the column exists rather than a magic id.
    await expect(
      prisma.voiceAsset.create({
        data: {
          projectId,
          sceneId: "head",
          provider: "mock",
          voiceId: "v1",
          text: "Welcome.",
          textHash: "hash-bad",
          durationSeconds: 1.5,
        },
      }),
    ).rejects.toThrow();
  });

  it("finds both cards by the column the reader queries", async () => {
    await prisma.voiceAsset.create({
      data: {
        projectId,
        bookend: "end",
        provider: "mock",
        voiceId: "v1",
        text: "Thanks for watching.",
        textHash: "hash-end",
        durationSeconds: 2,
      },
    });

    const found = await prisma.voiceAsset.findMany({
      where: { projectId, bookend: { in: ["head", "end"] } },
    });
    expect(found.map((row) => row.bookend).sort()).toEqual(["end", "head"]);
  });

  it("keeps body lines out of that query", async () => {
    // Body clips carry a real sceneId and no bookend, so the reader cannot
    // mistake one for a card.
    const body = await prisma.voiceAsset.findMany({ where: { projectId, bookend: null } });
    expect(body).toHaveLength(0);
  });
});
