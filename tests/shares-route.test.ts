import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { shareStats } from "@veyso/core";
import { prisma } from "@veyso/database";

vi.hoisted(() => {
  process.env.SETTINGS_SECRET = "shares-route-test-secret";
});

const { buildServer } = await import("@veyso/api");

const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

describe.skipIf(!databaseReachable)("managing a share", () => {
  const tag = randomUUID().replace(/-/g, "").slice(0, 6);
  const projectIds: string[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });
  afterAll(async () => {
    await app?.close();
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });

  const call = (method: "GET" | "PATCH" | "POST", path: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url: `/api/projects/${path}`, payload });

  async function demo(exported = true, name = `Share demo ${tag}`) {
    const project = await prisma.project.create({
      data: { name, kind: "demo" },
    });
    projectIds.push(project.id);
    if (exported) {
      const job = await prisma.job.create({ data: { projectId: project.id, type: "render" } });
      const renderJob = await prisma.renderJob.create({
        data: { projectId: project.id, jobId: job.id, timelineSnapshot: {} },
      });
      await prisma.renderOutput.create({
        data: { renderJobId: renderJob.id, key: `renders/${tag}-${randomUUID()}.mp4`, durationSeconds: 30 },
      });
    }
    return project;
  }

  async function launch(versions = 2) {
    const project = await prisma.project.create({
      data: { name: `Share launch ${tag}`, kind: "launch", status: "completed" },
    });
    projectIds.push(project.id);
    const ids: string[] = [];
    for (let number = 1; number <= versions; number++) {
      const job = await prisma.job.create({
        data: { projectId: project.id, type: "launch", status: "completed", payload: {}, maxAttempts: 1 },
      });
      const version = await prisma.launchVersion.create({
        data: {
          projectId: project.id,
          number,
          jobId: job.id,
          request: "r",
          status: "ready",
          videoKey: `renders/${tag}-v${number}.mp4`,
          durationSeconds: 20,
        },
      });
      ids.push(version.id);
    }
    return { project, ids };
  }

  it("creates the share once, unpublished", async () => {
    const project = await demo();
    const first = (await call("GET", `${project.id}/share`)).json();
    const second = (await call("GET", `${project.id}/share`)).json();
    expect(second.slug).toBe(first.slug);
    expect(first).toMatchObject({
      published: false,
      linkPath: `/v/${first.slug}`,
      embedPath: `/e/${first.slug}`,
      views: 0,
    });
    expect(first.slug).toMatch(/^[A-Za-z0-9]{10}$/);
    expect(first.version).toBeNull();
  });

  it("will not publish a demo with no export", async () => {
    const project = await demo(false);
    const settings = (await call("GET", `${project.id}/share`)).json();
    expect(settings).toMatchObject({ canPublish: false, reason: "Export the video first", languages: [] });
    const response = await call("PATCH", `${project.id}/share`, { published: true });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "nothing_to_publish", error: "Export the video first" });
  });

  it("publishes an exported demo, and the public route plays it", async () => {
    const project = await demo();
    const response = await call("PATCH", `${project.id}/share`, { published: true });
    expect(response.statusCode).toBe(200);
    const settings = response.json();
    expect(settings).toMatchObject({ published: true, canPublish: true, reason: null });
    expect(settings.languages).toEqual([{ code: "en", nativeName: "English" }]);
    const pub = await app.inject({ method: "GET", url: `/api/public/shares/${settings.slug}` });
    expect(pub.statusCode).toBe(200);
  });

  it("round-trips the player settings and rejects a bad startIn", async () => {
    const project = await demo();
    const response = await call("PATCH", `${project.id}/share`, {
      emailGate: true,
      startIn: "source",
      subtitlesWhenMuted: false,
    });
    expect(response.json()).toMatchObject({ emailGate: true, startIn: "source", subtitlesWhenMuted: false });
    const again = (await call("GET", `${project.id}/share`)).json();
    expect(again).toMatchObject({ emailGate: true, startIn: "source", subtitlesWhenMuted: false });
    const bad = await call("PATCH", `${project.id}/share`, { startIn: "x" });
    expect(bad.statusCode).toBe(400);
  });

  it("lists a launch film's ready versions and takes only its own", async () => {
    const { project, ids } = await launch();
    const other = await launch(1);
    const settings = (await call("GET", `${project.id}/share`)).json();
    expect(settings.version.ready.map((v: { number: number }) => v.number)).toEqual([2, 1]);
    expect(settings.version.chosen).toBeNull();
    expect(settings.version.playing).toEqual({ id: ids[1], number: 2 });

    const wrong = await call("PATCH", `${project.id}/share`, { launchVersionId: other.ids[0] });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({ code: "invalid_version" });

    const right = await call("PATCH", `${project.id}/share`, { launchVersionId: ids[0] });
    expect(right.statusCode).toBe(200);
    expect(right.json().version).toMatchObject({
      chosen: { id: ids[0], number: 1 },
      playing: { id: ids[0], number: 1 },
    });

    const onDemo = await demo();
    const refused = await call("PATCH", `${onDemo.id}/share`, { launchVersionId: ids[0] });
    expect(refused.statusCode).toBe(400);
  });

  it("keeps sharing the version playing once the chosen one is gone", async () => {
    const { project, ids } = await launch(3);
    await call("PATCH", `${project.id}/share`, { launchVersionId: ids[1] });
    await prisma.launchVersion.update({ where: { id: ids[1] }, data: { status: "failed" } });
    const stale = (await call("GET", `${project.id}/share`)).json();
    expect(stale.version).toMatchObject({ chosen: { id: ids[1], number: 2 }, playing: { id: ids[2], number: 3 } });

    const kept = await call("PATCH", `${project.id}/share`, { launchVersionId: ids[2] });
    expect(kept.statusCode).toBe(200);
    expect(kept.json().version).toMatchObject({
      chosen: { id: ids[2], number: 3 },
      playing: { id: ids[2], number: 3 },
    });
    expect((await prisma.share.findUniqueOrThrow({ where: { projectId: project.id } })).launchVersionId).toBe(ids[2]);
  });

  it("names languages made but not exported", async () => {
    const project = await demo();
    await prisma.videoLanguage.create({
      data: { projectId: project.id, language: "de", status: "ready", sourceFingerprint: "fp" },
    });
    const settings = (await call("GET", `${project.id}/share`)).json();
    expect(settings.notExported).toEqual([{ code: "de", nativeName: "Deutsch" }]);
    expect(settings.languages).toEqual([{ code: "en", nativeName: "English" }]);
  });

  it("makes a new link and retires the old one", async () => {
    const project = await demo();
    const before = (await call("PATCH", `${project.id}/share`, { published: true })).json();
    const after = (await call("POST", `${project.id}/share/new-link`)).json();
    expect(after.slug).not.toBe(before.slug);
    expect(after.published).toBe(true);
    const old = await app.inject({ method: "GET", url: `/api/public/shares/${before.slug}` });
    expect(old.statusCode).toBe(404);
    expect(old.json()).toMatchObject({ code: "not_available" });
    const fresh = await app.inject({ method: "GET", url: `/api/public/shares/${after.slug}` });
    expect(fresh.statusCode).toBe(200);
  });

  it("answers an unknown project's every route with 404", async () => {
    const missing = randomUUID();
    for (const [method, path] of [
      ["GET", "share"],
      ["PATCH", "share"],
      ["POST", "share/new-link"],
      ["GET", "share/stats"],
      ["GET", "share/leads"],
      ["GET", "share/leads.csv"],
    ] as const) {
      const response = await call(method, `${missing}/${path}`, method === "PATCH" ? { published: true } : undefined);
      expect(response.statusCode, `${method} ${path}`).toBe(404);
    }
  });

  async function seedViews(shareId: string, leadId: string | null = null) {
    const rows = [
      { viewerId: "a", surface: "link", language: "en", watchedSeconds: 30 },
      { viewerId: "b", surface: "link", language: "de", watchedSeconds: 15 },
      { viewerId: "c", surface: "embed", language: "en", watchedSeconds: 3 },
    ];
    for (const row of rows) {
      await prisma.shareView.create({ data: { shareId, durationSeconds: 30, leadId, ...row } });
    }
    return rows.map((row) => ({ ...row, surface: row.surface as "link" | "embed", durationSeconds: 30 }));
  }

  it("counts views, and the 30 day range leaves out an older one", async () => {
    const project = await demo();
    const settings = (await call("GET", `${project.id}/share`)).json();
    const share = await prisma.share.findUniqueOrThrow({ where: { slug: settings.slug } });
    const rows = await seedViews(share.id);

    const stats = (await call("GET", `${project.id}/share/stats`)).json();
    expect(stats).toMatchObject({ ...shareStats(rows), hasLeads: false });

    const old = await prisma.shareView.create({
      data: {
        shareId: share.id,
        viewerId: "old",
        surface: "link",
        language: "en",
        watchedSeconds: 30,
        durationSeconds: 30,
      },
    });
    await prisma.$executeRaw`UPDATE "ShareView" SET "startedAt" = now() - interval '40 days' WHERE id = ${old.id}`;
    const recent = (await call("GET", `${project.id}/share/stats?range=30d`)).json();
    expect(recent.views).toBe(3);
    const all = (await call("GET", `${project.id}/share/stats?range=all`)).json();
    expect(all.views).toBe(4);
    // The settings carry the same all-time count, for the project nav.
    expect((await call("GET", `${project.id}/share`)).json().views).toBe(4);
    expect((await call("GET", `${project.id}/share/stats?range=7d`)).statusCode).toBe(400);

    await prisma.shareLead.create({ data: { shareId: share.id, email: "x@example.test", language: "en" } });
    expect((await call("GET", `${project.id}/share/stats`)).json().hasLeads).toBe(true);
  });

  it("lists leads newest first, and exports them safely", async () => {
    const project = await demo(true, `Leads, "demo" ${tag}`);
    const settings = (await call("GET", `${project.id}/share`)).json();
    const share = await prisma.share.findUniqueOrThrow({ where: { slug: settings.slug } });
    const older = await prisma.shareLead.create({
      data: { shareId: share.id, email: "older@example.test", language: "en", firstSeenAt: new Date("2026-01-01") },
    });
    const newer = await prisma.shareLead.create({
      data: { shareId: share.id, email: "=cmd@example.test", language: "de", firstSeenAt: new Date("2026-02-01") },
    });
    await prisma.shareView.create({
      data: {
        shareId: share.id,
        viewerId: "a",
        surface: "link",
        language: "en",
        watchedSeconds: 15,
        durationSeconds: 30,
        leadId: older.id,
      },
    });
    await prisma.shareView.create({
      data: {
        shareId: share.id,
        viewerId: "a",
        surface: "link",
        language: "en",
        watchedSeconds: 30,
        durationSeconds: 30,
        leadId: older.id,
      },
    });
    await prisma.shareView.create({
      data: {
        shareId: share.id,
        viewerId: "b",
        surface: "embed",
        language: "de",
        watchedSeconds: 3,
        durationSeconds: 30,
        leadId: newer.id,
      },
    });

    const list = (await call("GET", `${project.id}/share/leads`)).json();
    expect(list).toMatchObject({ total: 2, page: 1, pageSize: 50 });
    expect(list.leads.map((l: { email: string }) => l.email)).toEqual(["=cmd@example.test", "older@example.test"]);
    expect(list.leads[0]).toMatchObject({ views: 1, furthestPercent: 10, language: "de" });
    expect(list.leads[1]).toMatchObject({ views: 2, furthestPercent: 100 });

    const csv = await call("GET", `${project.id}/share/leads.csv`);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(csv.headers["content-disposition"]).toMatch(/^attachment; filename="Leads, _demo_ [0-9a-f]+-emails\.csv"/);
    const lines = csv.body.split("\r\n");
    expect(lines[0]).toBe("email,first_watched,last_watched,views,furthest_percent,language");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toMatch(/^'=cmd@example\.test,/);
    expect(lines[2]).toMatch(/^older@example\.test,.*,2,100,en$/);
  });
});
