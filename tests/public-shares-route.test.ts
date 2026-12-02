import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@veyso/database";

vi.hoisted(() => {
  process.env.SETTINGS_SECRET = "public-share-test-secret";
});

const { buildServer } = await import("@veyso/api");

const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

const NOT_AVAILABLE = { error: "This video isn't available", code: "not_available" };
const tag = randomUUID().replace(/-/g, "").slice(0, 6);
const projectIds: string[] = [];
let counter = 0;
const slug = () => `${tag}${String(counter++).padStart(4, "0")}`;

async function demo(options: { exported?: boolean; german?: boolean } = {}) {
  const project = await prisma.project.create({ data: { name: `public share ${tag}`, kind: "demo" } });
  projectIds.push(project.id);
  const key = randomUUID();
  if (options.exported ?? true) {
    const job = await prisma.job.create({ data: { projectId: project.id, type: "render" } });
    const renderJob = await prisma.renderJob.create({
      data: { projectId: project.id, jobId: job.id, timelineSnapshot: {} },
    });
    await prisma.renderOutput.create({
      data: { renderJobId: renderJob.id, key: `renders/${tag}-${key}.mp4`, durationSeconds: 30 },
    });
  }
  if (options.german) {
    await prisma.videoLanguage.create({
      data: {
        projectId: project.id,
        language: "de",
        status: "ready",
        sourceFingerprint: "fp",
        videoKey: `renders/${tag}-${key}-de.mp4`,
        lines: [
          {
            id: "voice-a",
            english: "Open it.",
            text: "Öffne es.",
            budget: 6,
            startAt: 2,
            seconds: 3,
            clipKey: "clips/x.mp3",
            clipSeconds: 2.5,
          },
        ],
      },
    });
  }
  return project;
}

const share = (projectId: string, data: { published?: boolean; emailGate?: boolean } = {}) =>
  prisma.share.create({ data: { projectId, slug: slug(), published: data.published ?? true, ...data } });

describe.skipIf(!databaseReachable)("the public share routes", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildServer();
  });
  afterAll(async () => {
    await app?.close();
    if (databaseReachable) await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  });

  const get = (path: string, token?: string) =>
    app.inject({ method: "GET", url: path, headers: token ? { "x-share-token": token } : {} });
  const lead = (s: string, email: string, remoteAddress?: string) =>
    app.inject({
      method: "POST",
      url: `/api/public/shares/${s}/leads`,
      payload: { email, language: "en" },
      remoteAddress,
    });

  it("answers every unavailable share with the same body", async () => {
    const unpublished = await share((await demo()).id, { published: false });
    const noExport = await share((await demo({ exported: false })).id);
    const responses = await Promise.all([
      get("/api/public/shares/Zz9Zz9Zz9Z"),
      get(`/api/public/shares/${unpublished.slug}`),
      get(`/api/public/shares/${noExport.slug}`),
      get("/api/public/shares/..%2Fx"),
    ]);
    for (const response of responses) {
      expect(response.statusCode).toBe(404);
      expect(JSON.parse(response.body)).toMatchObject(NOT_AVAILABLE);
      expect(response.body).toBe(responses[0].body);
    }
  });

  it("plays a published demo with its languages and nothing internal", async () => {
    const project = await demo({ german: true });
    const made = await share(project.id);
    const response = await get(`/api/public/shares/${made.slug}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json();
    expect(body).toMatchObject({ madeWith: true, emailGate: false, startIn: "viewer", title: `public share ${tag}` });
    expect(body.languages.map((l: { code: string }) => l.code)).toEqual(["en", "de"]);
    expect(body.languages[0].video).toMatch(new RegExp(`^/assets/renders/${tag}-[0-9a-f-]{36}\\.mp4$`));
    expect(body.languages[1].video).toMatch(/^\/assets\//);
    expect(body.languages[1].cues.length).toBeGreaterThan(0);
    expect(response.body).not.toContain(project.id);
    expect(response.body).not.toContain(made.id);
    expect(response.body).not.toContain(made.slug);
  });

  it("holds the videos back until an email is given, and gives the same lead its token again", async () => {
    const made = await share((await demo({ german: true })).id, { emailGate: true });
    const locked = (await get(`/api/public/shares/${made.slug}`)).json();
    expect(locked.emailGate).toBe(true);
    expect(locked.title).toBeTruthy();
    for (const language of locked.languages) {
      expect(language.video).toBeNull();
      expect(language.cues).toEqual([]);
    }

    const first = await lead(made.slug, "  Priya@Acme.com ");
    expect(first.statusCode).toBe(200);
    const { token } = first.json();
    const open = (await get(`/api/public/shares/${made.slug}`, token)).json();
    expect(open.languages.every((l: { video: string | null }) => l.video?.startsWith("/assets/"))).toBe(true);
    expect(open.languages[1].cues.length).toBeGreaterThan(0);

    const before = await prisma.shareLead.findFirstOrThrow({ where: { shareId: made.id } });
    await new Promise((resolve) => setTimeout(resolve, 15));
    const second = await lead(made.slug, "priya@acme.com");
    expect(second.json().token).toBe(token);
    const rows = await prisma.shareLead.findMany({ where: { shareId: made.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe("priya@acme.com");
    expect(rows[0].lastSeenAt.getTime()).toBeGreaterThan(before.lastSeenAt.getTime());
  });

  it("gives two first submissions of the same email one lead", async () => {
    const made = await share((await demo()).id, { emailGate: true });
    const [a, b] = await Promise.all([
      lead(made.slug, "same@b.co", "203.0.113.92"),
      lead(made.slug, "same@b.co", "203.0.113.92"),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(a.json().token).toBe(b.json().token);
    expect(await prisma.shareLead.count({ where: { shareId: made.id } })).toBe(1);
  });

  it("refuses a bad email with its own code", async () => {
    const made = await share((await demo()).id, { emailGate: true });
    const response = await lead(made.slug, "nope");
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "invalid_email", error: "Enter a valid email" });
  });

  it("takes no lead on an ungated or unpublished share", async () => {
    const ungated = await share((await demo()).id);
    const hidden = await share((await demo()).id, { published: false, emailGate: true });
    for (const made of [ungated, hidden]) {
      const response = await lead(made.slug, "a@b.co");
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject(NOT_AVAILABLE);
    }
  });

  it("ends old tokens when the slug changes", async () => {
    const made = await share((await demo()).id, { emailGate: true });
    const { token } = (await lead(made.slug, "a@b.co")).json();
    const renamed = slug();
    await prisma.share.update({ where: { id: made.id }, data: { slug: renamed } });
    const body = (await get(`/api/public/shares/${renamed}`, token)).json();
    expect(body.languages[0].video).toBeNull();
  });

  it("reads the token from its header only, not the address", async () => {
    const made = await share((await demo()).id, { emailGate: true });
    const { token } = (await lead(made.slug, "q@b.co")).json();
    const viaQuery = (await get(`/api/public/shares/${made.slug}?token=${encodeURIComponent(token)}`)).json();
    expect(viaQuery.languages[0].video).toBeNull();
    expect((await get(`/api/public/shares/${made.slug}`, token)).json().languages[0].video).toMatch(/^\/assets\//);
  });

  it("takes a lead only in a language the video has", async () => {
    const made = await share((await demo({ german: true })).id, { emailGate: true });
    const send = (language: string) =>
      app.inject({
        method: "POST",
        url: `/api/public/shares/${made.slug}/leads`,
        payload: { email: `${language}@b.co`, language },
        remoteAddress: "203.0.113.90",
      });
    expect((await send("de")).statusCode).toBe(200);
    const refused = await send("fr");
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ code: "invalid_language" });
  });

  it("answers a malformed slug before it counts against the limit", async () => {
    const ip = "203.0.113.91";
    for (let i = 0; i < 12; i++) {
      const response = await lead("not-a-slug", `m${i}@b.co`, ip);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject(NOT_AVAILABLE);
    }
    const made = await share((await demo()).id, { emailGate: true });
    expect((await lead(made.slug, "m@b.co", ip)).statusCode).toBe(200);
  });

  it("limits leads to ten per window per address", async () => {
    const made = await share((await demo()).id, { emailGate: true });
    const ip = "203.0.113.77";
    for (let i = 0; i < 10; i++) expect((await lead(made.slug, `p${i}@b.co`, ip)).statusCode).toBe(200);
    const over = await lead(made.slug, "p11@b.co", ip);
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ code: "rate_limited" });
  });
});

describe.skipIf(!databaseReachable)("views of a published share", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildServer();
  });
  afterAll(async () => {
    await app?.close();
  });

  const post = (s: string, payload: unknown, remoteAddress = "198.51.100.1") =>
    app.inject({ method: "POST", url: `/api/public/shares/${s}/views`, payload: payload as object, remoteAddress });
  const patch = (s: string, id: string, payload: unknown, remoteAddress = "198.51.100.2") =>
    app.inject({
      method: "PATCH",
      url: `/api/public/shares/${s}/views/${id}`,
      payload: payload as object,
      remoteAddress,
    });
  const open = { viewerId: "viewer-1", surface: "link", language: "en" };
  const newView = async (shareId: string, durationSeconds = 30) =>
    prisma.shareView.create({ data: { shareId, viewerId: "v", surface: "link", language: "en", durationSeconds } });

  it("records a view of an ungated share", async () => {
    const made = await share((await demo({ german: true })).id);
    const response = await post(made.slug, { ...open, surface: "embed", language: "de" });
    expect(response.statusCode).toBe(201);
    const row = await prisma.shareView.findUniqueOrThrow({ where: { id: response.json().id } });
    expect(row).toMatchObject({
      shareId: made.id,
      surface: "embed",
      language: "de",
      viewerId: "viewer-1",
      watchedSeconds: 0,
      durationSeconds: 30,
      leadId: null,
    });
  });

  it("asks a gated share for its token, and links the lead when it has one", async () => {
    const made = await share((await demo()).id, { emailGate: true });
    const refused = await post(made.slug, open);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: "gate_required" });
    const { token } = (
      await app.inject({
        method: "POST",
        url: `/api/public/shares/${made.slug}/leads`,
        payload: { email: "v@acme.com", language: "en" },
        remoteAddress: "198.51.100.3",
      })
    ).json();
    const response = await post(made.slug, { ...open, leadToken: token });
    expect(response.statusCode).toBe(201);
    const row = await prisma.shareView.findUniqueOrThrow({ where: { id: response.json().id } });
    const lead = await prisma.shareLead.findFirstOrThrow({ where: { shareId: made.id } });
    expect(row.leadId).toBe(lead.id);
  });

  it("keeps the furthest point, caps it at the duration and updates the language", async () => {
    const made = await share((await demo({ german: true })).id);
    const view = await newView(made.id, 60);
    expect((await patch(made.slug, view.id, { watchedSeconds: 20, language: "en" })).statusCode).toBe(204);
    const second = await patch(made.slug, view.id, { watchedSeconds: 10, language: "de" });
    expect(second.statusCode).toBe(204);
    expect(second.body).toBe("");
    expect(await prisma.shareView.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({
      watchedSeconds: 20,
      language: "de",
    });
    await patch(made.slug, view.id, { watchedSeconds: 9999, language: "de" });
    expect((await prisma.shareView.findUniqueOrThrow({ where: { id: view.id } })).watchedSeconds).toBe(60);
  });

  it("will not touch a view that belongs to another share", async () => {
    const mine = await share((await demo({ german: true })).id);
    const other = await share((await demo()).id);
    const view = await newView(other.id);
    const response = await patch(mine.slug, view.id, { watchedSeconds: 5, language: "de" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject(NOT_AVAILABLE);
    expect(await prisma.shareView.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({
      watchedSeconds: 0,
      language: "en",
    });
  });

  it("closes a view after six hours", async () => {
    const made = await share((await demo({ german: true })).id);
    const view = await newView(made.id);
    await prisma.$executeRaw`UPDATE "ShareView" SET "updatedAt" = NOW() AT TIME ZONE 'UTC' - interval '7 hours' WHERE id = ${view.id}`;
    const response = await patch(made.slug, view.id, { watchedSeconds: 10, language: "de" });
    expect(response.statusCode).toBe(204);
    expect(await prisma.shareView.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({
      watchedSeconds: 0,
      language: "en",
    });
  });

  it("takes no view of an unpublished share", async () => {
    const hidden = await share((await demo()).id, { published: false });
    const response = await post(hidden.slug, open);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject(NOT_AVAILABLE);
  });

  it("refuses a language the video does not have", async () => {
    const made = await share((await demo({ german: true })).id);
    const refused = await post(made.slug, { ...open, language: "fr" });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ code: "invalid_language" });
    const view = await newView(made.id);
    const progress = await patch(made.slug, view.id, { watchedSeconds: 5, language: "<script>" });
    expect(progress.statusCode).toBe(400);
    expect(progress.json()).toMatchObject({ code: "invalid_language" });
    expect((await prisma.shareView.findUniqueOrThrow({ where: { id: view.id } })).language).toBe("en");
  });

  it("refuses a surface it does not know", async () => {
    const made = await share((await demo()).id);
    expect((await post(made.slug, { ...open, surface: "tv" })).statusCode).toBe(400);
  });
});
