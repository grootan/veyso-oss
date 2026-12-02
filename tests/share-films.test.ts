import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@veyso/database";
import { playable } from "../apps/api/src/share-films.js";

const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

const tag = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function project(kind: "demo" | "launch") {
  const made = await prisma.project.create({ data: { name: `share films ${tag}`, kind } });
  projectIds.push(made.id);
  return made.id;
}

/** A finished export: a render job with its output. */
async function render(projectId: string, key: string, durationSeconds: number, createdAt: Date) {
  const job = await prisma.job.create({ data: { projectId, type: "render" } });
  const renderJob = await prisma.renderJob.create({
    data: { projectId, jobId: job.id, timelineSnapshot: {}, createdAt },
  });
  await prisma.renderOutput.create({ data: { renderJobId: renderJob.id, key, durationSeconds } });
}

async function version(projectId: string, number: number, status: string, extra = {}) {
  const job = await prisma.job.create({ data: { projectId, type: "launch", status: "completed" } });
  return prisma.launchVersion.create({
    data: {
      projectId,
      number,
      jobId: job.id,
      request: "First version",
      status,
      videoKey: `renders/${tag}-${projectId}-v${number}.mp4`,
      thumbnailKey: `renders/${tag}-${projectId}-v${number}.jpg`,
      durationSeconds: 20 + number,
      ...extra,
    },
  });
}

const spoken = [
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
];

async function language(projectId: string, code: string, videoKey: string | null, launchVersionId?: string) {
  return prisma.videoLanguage.create({
    data: {
      projectId,
      language: code,
      status: "ready",
      sourceFingerprint: "fp",
      lines: spoken,
      videoKey,
      launchVersionId: launchVersionId ?? null,
    },
  });
}

afterAll(async () => {
  if (!databaseReachable) return;
  await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
});

describe.skipIf(!databaseReachable)("what a share plays", () => {
  it("is nothing for a demo with no render output", async () => {
    const id = await project("demo");
    expect(await playable({ projectId: id, launchVersionId: null })).toBeNull();
  });

  it("plays a demo's newest export, with no poster and no version", async () => {
    const id = await project("demo");
    await render(id, `renders/${tag}-old.mp4`, 10, new Date("2026-01-01"));
    await render(id, `renders/${tag}-new.mp4`, 42, new Date("2026-02-01"));
    const played = await playable({ projectId: id, launchVersionId: null });
    expect(played).toMatchObject({ poster: null, durationSeconds: 42, version: null });
    expect(played?.films).toHaveLength(1);
    expect(played?.films[0]).toMatchObject({ code: "en", video: `/assets/renders/${tag}-new.mp4` });
  });

  it("lists a demo's exported languages after English, and only those", async () => {
    const id = await project("demo");
    await render(id, `renders/${tag}-d.mp4`, 30, new Date());
    await language(id, "de", `renders/${tag}-de.mp4`);
    await language(id, "fr", null);
    const other = await version(await project("launch"), 1, "ready");
    await language(id, "es", `renders/${tag}-es.mp4`, other.id);
    const films = (await playable({ projectId: id, launchVersionId: null }))?.films ?? [];
    expect(films.map((film) => film.code)).toEqual(["en", "de"]);
    expect(films[1]).toMatchObject({ nativeName: "Deutsch", direction: "ltr", video: `/assets/renders/${tag}-de.mp4` });
  });

  it("plays the shared launch version, its poster and its languages", async () => {
    const id = await project("launch");
    const v1 = await version(id, 1, "ready");
    const v2 = await version(id, 2, "ready");
    await language(id, "de", `renders/${tag}-v1-de.mp4`, v1.id);
    await language(id, "fr", `renders/${tag}-v2-fr.mp4`, v2.id);
    const played = await playable({ projectId: id, launchVersionId: v1.id });
    expect(played).toMatchObject({
      poster: `/assets/${v1.thumbnailKey}`,
      version: { id: v1.id, number: 1 },
      durationSeconds: 21,
    });
    expect(played?.films.map((film) => [film.code, film.video])).toEqual([
      ["en", `/assets/${v1.videoKey}`],
      ["de", `/assets/renders/${tag}-v1-de.mp4`],
    ]);
  });

  it("plays the newest ready version when the shared one is removed or not named", async () => {
    const id = await project("launch");
    await version(id, 1, "ready");
    const v2 = await version(id, 2, "ready");
    const removed = await version(id, 3, "removed");
    await version(id, 4, "failed");
    expect((await playable({ projectId: id, launchVersionId: removed.id }))?.version).toEqual({ id: v2.id, number: 2 });
    expect((await playable({ projectId: id, launchVersionId: null }))?.version).toEqual({ id: v2.id, number: 2 });
  });

  it("is nothing for a launch project with no ready version", async () => {
    const id = await project("launch");
    const made = await version(id, 1, "making", { videoKey: null });
    expect(await playable({ projectId: id, launchVersionId: made.id })).toBeNull();
  });

  it("carries a language's cues", async () => {
    const id = await project("demo");
    await render(id, `renders/${tag}-c.mp4`, 30, new Date());
    await language(id, "de", `renders/${tag}-c-de.mp4`);
    const films = (await playable({ projectId: id, launchVersionId: null }))?.films ?? [];
    expect(films[1]?.cues.length).toBeGreaterThan(0);
  });
});
