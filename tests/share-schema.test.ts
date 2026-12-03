import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@veyso/database";

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

describe.skipIf(!databaseReachable)("the share tables", () => {
  const projectIds: string[] = [];
  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });

  it("keeps one share per project, its views and emails, and deletes them with the project", async () => {
    const project = await prisma.project.create({ data: { name: "Share schema" } });
    projectIds.push(project.id);
    const share = await prisma.share.create({ data: { projectId: project.id, slug: `S${Date.now()}`.slice(0, 10) } });
    expect(share).toMatchObject({
      published: false,
      startIn: "viewer",
      subtitlesWhenMuted: true,
      emailGate: false,
      launchVersionId: null,
    });

    await expect(prisma.share.create({ data: { projectId: project.id, slug: "otherslug1" } })).rejects.toThrow();

    const lead = await prisma.shareLead.create({ data: { shareId: share.id, email: "a@b.co", language: "en" } });
    await expect(
      prisma.shareLead.create({ data: { shareId: share.id, email: "a@b.co", language: "de" } }),
    ).rejects.toThrow();
    await prisma.shareView.create({
      data: {
        shareId: share.id,
        viewerId: "v1",
        surface: "link",
        language: "en",
        durationSeconds: 60,
        leadId: lead.id,
      },
    });

    // Removing the lead keeps the view, unlinked.
    await prisma.shareLead.delete({ where: { id: lead.id } });
    expect((await prisma.shareView.findFirstOrThrow({ where: { shareId: share.id } })).leadId).toBeNull();

    await prisma.project.delete({ where: { id: project.id } });
    expect(await prisma.share.count({ where: { id: share.id } })).toBe(0);
    expect(await prisma.shareView.count({ where: { shareId: share.id } })).toBe(0);
  });
});
