import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@veyso/database";

/**
 * Stored files go to a folder of their own, set before the API makes its
 * storage, so the master and the zip are tested on real files.
 */
const folders = vi.hoisted(() => {
  const base = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/veyso-languages-${Date.now()}`;
  process.env.LOCAL_STORAGE_PATH = `${base}/storage`;
  process.env.WORK_DIR = `${base}/work`;
  return { base };
});

const { buildServer } = await import("@veyso/api");
const { createStorage } = await import("@veyso/media");
const { unzipSync } = await import("../apps/api/node_modules/fflate/esm/index.mjs");
const { demoFingerprint, languageKeyPrefix, timelineSchema } = await import("@veyso/core");
const { signZipLink } = await import("../apps/api/src/download-link.js");

const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

type View = { code: string; status: string; outOfDate: boolean; runsLong: number };
type Listing = {
  source: string;
  languages: View[];
  available: { code: string; wholeVideo: boolean }[];
  canTranslate: boolean;
  reason?: string;
};

describe.skipIf(!databaseReachable)("the video language routes", () => {
  const tag = Math.random().toString(36).slice(2);
  const projectIds: string[] = [];
  const storage = createStorage();
  let app: FastifyInstance;
  let scratch: string;

  beforeAll(async () => {
    app = await buildServer();
    scratch = await mkdtemp(join(process.env.TMPDIR ?? "/tmp", "veyso-languages-files-"));
  });

  afterAll(async () => {
    await app?.close();
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await rm(scratch, { recursive: true, force: true });
    await rm(folders.base, { recursive: true, force: true });
  });

  /** A stored file with these bytes, as the worker would leave it. */
  const stored = async (name: string, bytes: string, prefix = "languages") => {
    const path = join(scratch, `${Math.random().toString(36).slice(2)}-${name}`);
    await writeFile(path, bytes);
    return (await storage.upload({ filename: name, source: path, prefix })).key;
  };

  /**
   * A product demo with two narrated lines, a HEAD card and a callout with
   * words on them. No master: a demo's languages are voiced without one.
   */
  const demo = async (options: { narrated?: boolean } = {}) => {
    const narrated = options.narrated ?? true;
    const project = await prisma.project.create({
      data: { name: "Acme demo", kind: "demo", status: "completed" },
    });
    projectIds.push(project.id);
    const script = await prisma.script.create({ data: { projectId: project.id, provider: "test" } });
    const scenes = await Promise.all(
      ["Open the dashboard.", "Send the invoice."].map((text, index) =>
        prisma.scene.create({ data: { projectId: project.id, scriptId: script.id, index, script: text } }),
      ),
    );
    // A body voice track is named after its scene, which is how its words are found.
    const timeline = timelineSchema.parse({
      sections: {
        head: {
          id: "head",
          type: "head",
          duration: 2,
          content: { kind: "card", elements: [{ id: "t1", kind: "text", text: "Acme in two minutes" }] },
        },
        body: {
          id: "body",
          type: "body",
          assetKey: "recording.mp4",
          duration: 30,
          focus: [
            {
              id: "f1",
              mode: "callout",
              start: 2,
              duration: 2,
              label: "Click New invoice",
              target: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
            },
          ],
        },
      },
      audio: narrated
        ? scenes.map((scene, index) => ({
            id: `voice-${scene.id}`,
            role: "body-voice",
            assetKey: `voice-${index}.mp3`,
            startAt: 2 + index * 12,
            duration: 4,
          }))
        : [{ id: "original", role: "original", assetKey: "o.mp3", startAt: 0, duration: 30 }],
    });
    await prisma.timeline.create({ data: { projectId: project.id, data: timeline } });
    return { projectId: project.id, timeline };
  };

  /** Two translated lines, the first running long when the language is ready. */
  const lines = (runsLong: boolean) => [
    { id: "voice-a", english: "Open it.", text: "Öffne es.", budget: 6, startAt: 2, seconds: 3, runsLong },
    { id: "voice-b", english: "Send it.", text: "Sende es.", budget: 6, startAt: 5, seconds: 3, runsLong: false },
  ];
  /** A German row in this status, with a finished job; `extra` sets anything else (depth, texts, files…). */
  const language = async (projectId: string, status: string, fingerprint: string, extra = {}) => {
    const job = await prisma.job.create({
      data: { projectId, type: "translate", status: "completed", payload: {}, maxAttempts: 1 },
    });
    return prisma.videoLanguage.create({
      data: {
        projectId,
        language: "de",
        status,
        sourceFingerprint: fingerprint,
        jobId: job.id,
        lines: lines(status === "ready"),
        ...extra,
      },
    });
  };

  /** A browser export posted as the page posts it: the sizes, then the file. */
  const uploadRender = (projectId: string, fields: Record<string, string>) => {
    const boundary = "----veysorender";
    const all = { width: "1280", height: "720", fps: "30", durationSeconds: "30", ...fields };
    const payload = [
      ...Object.entries(all).flatMap(([name, value]) => [
        `--${boundary}`,
        `Content-Disposition: form-data; name="${name}"`,
        "",
        value,
      ]),
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="render.mp4"',
      "Content-Type: video/mp4",
      "",
      "rendered picture",
      `--${boundary}--`,
      "",
    ].join("\r\n");
    return app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/render/browser`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
  };

  const list = async (projectId: string, version?: string) => {
    const response = await app.inject({
      method: "GET",
      url: `/api/projects/${projectId}/languages${version ? `?version=${version}` : ""}`,
    });
    expect(response.statusCode).toBe(200);
    return response.json() as Listing;
  };
  const make = (projectId: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/api/projects/${projectId}/languages`, payload: body });

  it("makes the chosen languages, each with its own job", async () => {
    const { projectId } = await demo();
    const listing = await list(projectId);
    expect(listing).toMatchObject({ source: "en", canTranslate: true, languages: [] });
    expect(listing.available.map((one) => one.code)).not.toContain("en");
    for (const entry of listing.available) {
      expect(entry).not.toHaveProperty("priceUsd");
      expect(entry).not.toHaveProperty("videoPriceUsd");
    }
    expect(listing).not.toHaveProperty("balanceUsd");
    expect(listing).not.toHaveProperty("freeForever");

    const response = await make(projectId, { languages: ["de", "ja"], review: true });
    expect(response.statusCode).toBe(202);
    for (const view of (response.json() as { languages: Record<string, unknown>[] }).languages) {
      expect(view).not.toHaveProperty("priceUsd");
      expect(view).not.toHaveProperty("heldUsd");
    }
    const rows = await prisma.videoLanguage.findMany({ where: { projectId }, orderBy: { language: "asc" } });
    expect(rows.map((row) => [row.language, row.status])).toEqual([
      ["de", "translating"],
      ["ja", "translating"],
    ]);
    for (const row of rows) {
      const job = await prisma.job.findUniqueOrThrow({ where: { id: row.jobId! } });
      expect(job).toMatchObject({ type: "translate", status: "queued", maxAttempts: 1 });
      expect(job.payload).toEqual({ languageId: row.id, review: true, depth: "voice" });
    }
  });

  it("is all or nothing: one language already made refuses the whole request", async () => {
    const { projectId } = await demo();
    expect((await make(projectId, { languages: ["de"], review: true })).statusCode).toBe(202);

    const response = await make(projectId, { languages: ["fr", "de"], review: true });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "already_exists", details: { languages: ["de"] } });
    expect(await prisma.videoLanguage.count({ where: { projectId, language: "fr" } })).toBe(0);
    expect(await prisma.job.count({ where: { projectId } })).toBe(1);
  });

  it("makes a failed language again in its own row, once its job has died", async () => {
    const { projectId } = await demo();
    expect((await make(projectId, { languages: ["tr"], review: true })).statusCode).toBe(202);
    const first = await prisma.videoLanguage.findFirstOrThrow({ where: { projectId, language: "tr" } });
    // The worker died with the job: the language is settled as failed.
    await prisma.job.update({ where: { id: first.jobId! }, data: { status: "failed" } });
    const listing = await list(projectId);
    expect(listing.languages.find((one) => one.code === "tr")).toMatchObject({ status: "failed" });

    expect((await make(projectId, { languages: ["tr"], review: true })).statusCode).toBe(202);
    const again = await prisma.videoLanguage.findMany({ where: { projectId, language: "tr" } });
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: first.id, status: "translating", error: null });
    expect(again[0].jobId).not.toBe(first.jobId);
  });

  it("refuses the source language and an unknown one", async () => {
    const { projectId } = await demo();
    for (const languages of [["en"], ["xx"]]) {
      const response = await make(projectId, { languages, review: true });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "invalid_language" });
    }
  });

  it("offers nothing for a video with no narration", async () => {
    const silent = await demo({ narrated: false });
    expect(await list(silent.projectId)).toMatchObject({ canTranslate: false, reason: "no_narration" });
    const response = await make(silent.projectId, { languages: ["de"], review: true });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "no_narration" });
  });

  it("answers a project that does not exist as not found, on every route", async () => {
    const projectId = randomUUID();
    const urls: [string, string][] = [
      ["GET", `/api/projects/${projectId}/languages`],
      ["POST", `/api/projects/${projectId}/languages`],
      ["PATCH", `/api/projects/${projectId}/languages/de`],
      ["POST", `/api/projects/${projectId}/languages/de/voice`],
      ["POST", `/api/projects/${projectId}/languages/de/update`],
      ["DELETE", `/api/projects/${projectId}/languages/de`],
      ["GET", `/api/projects/${projectId}/languages/download.zip`],
    ];
    for (const [method, url] of urls) {
      const response = await app.inject({
        method: method as "GET",
        url,
        payload: method === "GET" ? undefined : { languages: ["fr"], review: true, lines: [{ id: "x", text: "y" }] },
      });
      expect([method, url, response.statusCode]).toEqual([method, url, 404]);
    }
  });

  it("carries a language's step, progress and time left while it is made", async () => {
    const { projectId } = await demo({ narrated: true });
    const job = await prisma.job.create({
      data: {
        projectId,
        type: "language_voice",
        status: "processing",
        payload: {},
        maxAttempts: 1,
        step: "voicing",
        progress: 0.4,
        startedAt: new Date(),
        lockedAt: new Date(),
      },
    });
    await language(projectId, "voicing", "x", { jobId: job.id });
    const response = await app.inject({ method: "GET", url: `/api/projects/${projectId}/languages` });
    const german = response.json().languages.find((one: { code: string }) => one.code === "de");
    expect(german).toMatchObject({ step: "voicing", progress: 0.4, eta: { kind: expect.any(String) } });
  });

  describe("a launch video's languages", () => {
    const launch = async (status: "ready" | "making", page = false) => {
      const project = await prisma.project.create({
        data: { name: "Acme launch", kind: "launch", status: "completed" },
      });
      projectIds.push(project.id);
      const job = await prisma.job.create({
        data: { projectId: project.id, type: "launch", status: "completed", payload: {}, maxAttempts: 1 },
      });
      const version = await prisma.launchVersion.create({
        data: {
          projectId: project.id,
          number: 1,
          jobId: job.id,
          request: "First version",
          status,
          script: "Acme gets you paid. Faster than ever!",
          videoKey: status === "ready" ? `renders/${tag}-${project.id}.mp4` : null,
          durationSeconds: status === "ready" ? 20 : null,
          ...(page
            ? {
                pageKey: `launch-pages/${tag}-${project.id}.html`,
                pageKind: "page",
                templateId: "neon",
                screenCharacters: 180,
              }
            : {}),
        },
      });
      return { projectId: project.id, versionId: version.id };
    };

    it("belongs to a version, and only a ready one takes languages", async () => {
      const ready = await launch("ready");
      const listing = await list(ready.projectId, ready.versionId);
      expect(listing).toMatchObject({ source: "en", canTranslate: true });
      const made = await make(ready.projectId, { languages: ["es"], review: false, version: ready.versionId });
      expect(made.statusCode).toBe(202);
      expect(
        await prisma.videoLanguage.findFirst({
          where: { projectId: ready.projectId, launchVersionId: ready.versionId },
        }),
      ).toMatchObject({ language: "es", status: "translating" });
      // A launch film's language is voice: no whole video to raise it to.
      const es = (await list(ready.projectId, ready.versionId)).languages.find((one) => one.code === "es") as View & {
        canRaise: boolean;
      };
      expect(es.canRaise).toBe(false);

      const making = await launch("making");
      expect(await list(making.projectId, making.versionId)).toMatchObject({
        canTranslate: false,
        reason: "version_not_ready",
      });
      const refused = await make(making.projectId, {
        languages: ["es"],
        review: false,
        version: making.versionId,
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: "version_not_ready" });
    });
  });

  describe("a launch film's whole video", () => {
    /** A ready film; its page kept (showing words, or "blank" — none), or not kept. */
    const launchFilm = async (page: boolean | "blank") => {
      const project = await prisma.project.create({
        data: { name: "Zentre AI launch", kind: "launch", status: "completed" },
      });
      projectIds.push(project.id);
      const job = await prisma.job.create({
        data: {
          projectId: project.id,
          type: "launch",
          status: "completed",
          payload: { name: "Zentre AI" },
          maxAttempts: 1,
        },
      });
      const version = await prisma.launchVersion.create({
        data: {
          projectId: project.id,
          number: 1,
          jobId: job.id,
          request: "First version",
          status: "ready",
          script: "Your team wants AI. Zentre AI. Choose Mistral, Claude or Gemini. GDPR compliant.",
          videoKey: `renders/${tag}-${project.id}.mp4`,
          durationSeconds: 50,
          ...(page
            ? {
                pageKey: `launch-pages/${tag}-${project.id}.html`,
                pageKind: "page",
                templateId: "neon",
                screenCharacters: page === "blank" ? 0 : 180,
              }
            : {}),
        },
      });
      return { projectId: project.id, versionId: version.id };
    };

    it("is offered when the film's page was kept, and made at that depth", async () => {
      const film = await launchFilm(true);
      const listing = await list(film.projectId, film.versionId);
      const de = listing.available.find((one) => one.code === "de")!;
      expect(listing.canDrawWords).toBe(true);
      expect(de.wholeVideo).toBe(true);
      // A voice-only language is offered as voice, whatever the film.
      expect(listing.available.find((one) => one.code === "ar")!.wholeVideo).toBe(false);

      const made = await make(film.projectId, {
        languages: ["de"],
        review: true,
        version: film.versionId,
        depth: "video",
      });
      expect(made.statusCode).toBe(202);
      const row = await prisma.videoLanguage.findFirstOrThrow({ where: { projectId: film.projectId, language: "de" } });
      const job = await prisma.job.findUniqueOrThrow({ where: { id: row.jobId! } });
      expect(job.payload).toMatchObject({ depth: "video" });
    });

    it("is not offered for a film made before its page was kept: voice and subtitles only", async () => {
      const film = await launchFilm(false);
      const listing = await list(film.projectId, film.versionId);
      const de = listing.available.find((one) => one.code === "de")!;
      expect(listing.canDrawWords).toBe(false);
      expect(de.wholeVideo).toBe(false);
    });

    it("is not offered for a film whose page shows no words: there is nothing to draw again", async () => {
      const film = await launchFilm("blank");
      const listing = await list(film.projectId, film.versionId);
      expect(listing.canDrawWords).toBe(false);
      expect(listing.available.find((one) => one.code === "de")!.wholeVideo).toBe(false);
    });

    it("finds the words kept as written, saves the customer's own list, and goes back to the found one", async () => {
      const film = await launchFilm(true);
      const url = `/api/projects/${film.projectId}/keep-terms`;
      const found = (await app.inject({ method: "GET", url })).json();
      expect(found).toMatchObject({ custom: false, productName: "Zentre AI" });
      expect(found.terms).toEqual(expect.arrayContaining(["Zentre AI", "Mistral", "Claude", "Gemini", "GDPR"]));

      const saved = await app.inject({
        method: "PUT",
        url,
        payload: { terms: ["Zentre AI", "Mistral", "mistral"] },
      });
      expect(saved.json()).toMatchObject({ custom: true, terms: ["Zentre AI", "mistral"] });
      expect((await app.inject({ method: "GET", url })).json()).toMatchObject({ custom: true });

      const reset = await app.inject({ method: "PUT", url, payload: { terms: null } });
      expect(reset.json()).toMatchObject({ custom: false });
      expect((await app.inject({ method: "PUT", url, payload: { terms: [""] } })).statusCode).toBe(400);
    });
  });

  describe("review, voicing and revoicing", () => {
    const voice = (projectId: string) =>
      app.inject({ method: "POST", url: `/api/projects/${projectId}/languages/de/voice` });

    it("approves a reviewed script once: the second click finds it already voicing", async () => {
      const { projectId, timeline } = await demo();
      const row = await language(projectId, "review", demoFingerprint(timeline));

      const edit = await app.inject({
        method: "PATCH",
        url: `/api/projects/${projectId}/languages/de`,
        payload: { lines: [{ id: "voice-b", text: "Schick es." }] },
      });
      expect(edit.statusCode).toBe(200);

      const first = await voice(projectId);
      expect(first.statusCode).toBe(202);
      const voicing = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      expect(voicing.status).toBe("voicing");
      const job = await prisma.job.findUniqueOrThrow({ where: { id: voicing.jobId! } });
      expect(job).toMatchObject({ type: "language_voice", status: "queued" });
      expect(job.payload).toEqual({ languageId: row.id });
      expect((voicing.lines as { text: string }[])[1].text).toBe("Schick es.");

      const second = await voice(projectId);
      expect(second.statusCode).toBe(409);
      expect(await prisma.job.count({ where: { projectId, type: "language_voice" } })).toBe(1);
    });

    it("revoices only the edited long lines of a ready language", async () => {
      const { projectId, timeline } = await demo();
      const row = await language(projectId, "ready", demoFingerprint(timeline));
      const patch = (id: string) =>
        app.inject({
          method: "PATCH",
          url: `/api/projects/${projectId}/languages/de`,
          payload: { lines: [{ id, text: "Kürzer." }] },
        });

      // A line that did not run long cannot be changed for free.
      expect((await patch("voice-b")).json()).toMatchObject({ code: "not_editable" });
      expect((await voice(projectId)).json()).toMatchObject({ code: "nothing_to_revoice" });
      expect((await patch("voice-a")).statusCode).toBe(200);

      expect((await voice(projectId)).statusCode).toBe(202);
      const revoicing = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      expect(revoicing.status).toBe("revoicing");
      const job = await prisma.job.findUniqueOrThrow({ where: { id: revoicing.jobId! } });
      expect(job.payload).toEqual({ languageId: row.id, lineIds: ["voice-a"], revoice: true });
      // The flags stay until the worker has voiced the line, so a revoice that dies can be asked for again.
      expect((revoicing.lines as { edited?: boolean }[])[0].edited).toBe(true);
      expect((await voice(projectId)).statusCode).toBe(409);
    });

    it("caps a revoice's line at half again its budget", async () => {
      const { projectId, timeline } = await demo();
      await language(projectId, "ready", demoFingerprint(timeline));
      const patch = (words: number) =>
        app.inject({
          method: "PATCH",
          url: `/api/projects/${projectId}/languages/de`,
          payload: { lines: [{ id: "voice-a", text: Array(words).fill("Wort").join(" ") }] },
        });
      // The budget is 6 words: 9 is allowed, 10 is not.
      const long = await patch(10);
      expect(long.statusCode).toBe(400);
      expect(long.json()).toMatchObject({ code: "line_too_long", details: { id: "voice-a", budget: 6 } });
      expect((await patch(9)).statusCode).toBe(200);
    });

    it("settles a revoice whose job died back to ready: downloadable and revoiceable", async () => {
      const { projectId, timeline } = await demo();
      const edited = lines(true).map((line, i) => (i === 0 ? { ...line, text: "Kürzer.", edited: true } : line));
      const row = await language(projectId, "revoicing", demoFingerprint(timeline), {
        lines: edited,
        videoKey: await stored("v-de.mp4", "video de"),
        vttKey: await stored("s-de.vtt", "WEBVTT de"),
      });
      await prisma.job.update({ where: { id: row.jobId! }, data: { status: "failed" } });

      const listing = await list(projectId);
      const view = listing.languages.find((one) => one.code === "de") as View & {
        error: string | null;
        canRemake: boolean;
      };
      expect(view).toMatchObject({
        status: "ready",
        error: "The changed lines could not be voiced — try again",
        canRemake: false,
      });
      expect(listing.available.map((one) => one.code)).not.toContain("de");
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("ready");

      const zip = await app.inject({
        method: "GET",
        url: `/api/projects/${projectId}/languages/download.zip`,
      });
      expect(Object.keys(unzipSync(new Uint8Array(zip.rawPayload))).sort()).toEqual([
        "Acme-demo-German.mp4",
        "Acme-demo-German.vtt",
      ]);

      const again = await voice(projectId);
      expect(again.statusCode).toBe(202);
      const job = await prisma.job.findUniqueOrThrow({
        where: { id: (await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).jobId! },
      });
      expect(job.payload).toEqual({ languageId: row.id, lineIds: ["voice-a"], revoice: true });
    });

    it("keeps a made demo language with only its voice ready when its update's job dies", async () => {
      const { projectId } = await demo();
      const audioKey = await stored("v-de.mp3", "voice de");
      const row = await language(projectId, "translating", "0000000000000000", { audioKey });
      await prisma.job.update({ where: { id: row.jobId! }, data: { status: "failed" } });

      const listing = await list(projectId);
      const view = listing.languages.find((one) => one.code === "de") as View & { error: string | null };
      expect(view).toMatchObject({ status: "ready", outOfDate: true });
      expect(view.error).toMatch(/previous version is still here/);
      expect(await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        status: "ready",
        audioKey,
      });
      expect(await storage.exists(audioKey)).toBe(true);
    });

    it("refuses to revoice a language the English has moved on from", async () => {
      const { projectId } = await demo();
      await language(projectId, "ready", "0123456789abcdef", {
        lines: lines(true).map((line, i) => (i === 0 ? { ...line, edited: true } : line)),
      });
      const refused = await voice(projectId);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: "out_of_date" });
    });

    it("updates an out-of-date language", async () => {
      const { projectId } = await demo();
      const row = await language(projectId, "ready", "0000000000000000");
      const listing = await list(projectId);
      const view = listing.languages.find((one) => one.code === "de")!;
      expect(view.outOfDate).toBe(true);
      const update = () => app.inject({ method: "POST", url: `/api/projects/${projectId}/languages/de/update` });

      expect((await update()).statusCode).toBe(202);
      const updated = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      expect(updated).toMatchObject({ status: "translating" });
      expect(updated.jobId).not.toBe(row.jobId);
      expect((await update()).json()).toMatchObject({ code: "in_progress" });
    });

    it("keeps a made language ready with its files when its update fails, still out of date", async () => {
      const { projectId } = await demo();
      const row = await language(projectId, "ready", "0000000000000000", {
        videoKey: await stored("v-de.mp4", "video de"),
      });
      const update = await app.inject({
        method: "POST",
        url: `/api/projects/${projectId}/languages/de/update`,
      });
      expect(update.statusCode).toBe(202);
      const updating = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      // The worker died without saying why.
      await prisma.job.update({ where: { id: updating.jobId! }, data: { status: "failed" } });

      const listing = await list(projectId);
      const view = listing.languages.find((one) => one.code === "de") as View & {
        error: string | null;
        canRemake: boolean;
      };
      expect(view).toMatchObject({ status: "ready", outOfDate: true, canRemake: true });
      expect(view.error).toMatch(/previous version is still here/);
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).videoKey).toBe(row.videoKey);
      const zip = await app.inject({
        method: "GET",
        url: `/api/projects/${projectId}/languages/download.zip`,
      });
      expect(Object.keys(unzipSync(new Uint8Array(zip.rawPayload)))).toEqual(["Acme-demo-German.mp4"]);
    });
  });

  describe("a language whose worker died mid-job", () => {
    const anHourAgo = () => new Date(Date.now() - 60 * 60_000);
    const dies = (jobId: string, lockedAt = anHourAgo()) =>
      prisma.job.update({
        where: { id: jobId },
        data: { status: "processing", attemptCount: 1, maxAttempts: 1, lockedAt },
      });

    it("is settled as failed and its job cancelled", async () => {
      const { projectId } = await demo();
      expect((await make(projectId, { languages: ["de"], review: false })).statusCode).toBe(202);
      const row = await prisma.videoLanguage.findFirstOrThrow({ where: { projectId, language: "de" } });

      // Heard from a moment ago: still being made.
      await dies(row.jobId!, new Date());
      const alive = await list(projectId);
      expect(alive.languages[0]).toMatchObject({ status: "translating" });

      // Quiet for an hour with no attempts left: the queue will never take it again.
      await dies(row.jobId!);
      const settled = await list(projectId);
      expect(settled.languages[0]).toMatchObject({ status: "failed" });
      expect((await prisma.job.findUniqueOrThrow({ where: { id: row.jobId! } })).status).toBe("cancelled");
    });

    it("is left alone when its worker reports in between the check and the cancel, so it is never failed", async () => {
      const { projectId } = await demo();
      expect((await make(projectId, { languages: ["de"], review: false })).statusCode).toBe(202);
      const row = await prisma.videoLanguage.findFirstOrThrow({ where: { projectId, language: "de" } });
      // Heard from a moment ago in the database, but the page's clock reads it
      // an hour later: the snapshot says dead, the cancel finds it alive.
      await dies(row.jobId!, new Date());
      const realNow = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(realNow + 60 * 60_000);
      try {
        const listing = await list(projectId);
        expect(listing.languages[0]).toMatchObject({ status: "translating" });
      } finally {
        clock.mockRestore();
      }
      expect((await prisma.job.findUniqueOrThrow({ where: { id: row.jobId! } })).status).toBe("processing");
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("translating");
    });

    it("goes back to ready from a revoice, as a revoice whose job failed does", async () => {
      const { projectId, timeline } = await demo();
      const job = await prisma.job.create({
        data: { projectId, type: "language_voice", status: "queued", payload: {}, maxAttempts: 1 },
      });
      const row = await prisma.videoLanguage.create({
        data: {
          projectId,
          language: "de",
          status: "revoicing",
          sourceFingerprint: demoFingerprint(timeline),
          jobId: job.id,
          lines: [],
          videoKey: await stored("v-de.mp4", "video de"),
        },
      });
      await dies(job.id);

      const view = (await list(projectId)).languages[0] as View & { error: string | null };
      expect(view).toMatchObject({ status: "ready", error: "The changed lines could not be voiced — try again" });
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("ready");
      expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("cancelled");
    });
  });

  describe("discarding", () => {
    const discard = (projectId: string, code = "de") =>
      app.inject({ method: "DELETE", url: `/api/projects/${projectId}/languages/${code}` });
    const scriptLines = [{ id: "voice-a", english: "Open it.", text: "Öffne es.", budget: 6, startAt: 2, seconds: 3 }];
    const languageRow = async (projectId: string, status: string, fingerprint: string, extra = {}) => {
      const job = await prisma.job.create({
        data: { projectId, type: "translate", status: "completed", payload: {}, maxAttempts: 1 },
      });
      return prisma.videoLanguage.create({
        data: {
          projectId,
          language: "de",
          status,
          sourceFingerprint: fingerprint,
          jobId: job.id,
          lines: scriptLines,
          ...extra,
        },
      });
    };

    it("removes a script in review with its files; offers the language again", async () => {
      const { projectId, timeline } = await demo();
      const row = await languageRow(projectId, "review", demoFingerprint(timeline));
      const folder = `lang-${row.id.replace(/-/g, "")}`;
      const key = await stored("draft.mp3", "draft", folder);
      await prisma.videoAsset.create({
        data: { projectId, key, filename: "draft.mp3", mimeType: "audio/mpeg", sizeBytes: 5n, kind: "voice" },
      });
      const before = await list(projectId);
      expect(before.languages[0]).toMatchObject({ status: "review", canDiscard: true });

      const response = await discard(projectId);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ language: null });
      expect(await prisma.videoLanguage.findUnique({ where: { id: row.id } })).toBeNull();
      expect(await prisma.videoAsset.count({ where: { projectId, key } })).toBe(0);
      expect(await storage.exists(key)).toBe(false);
      const after = await list(projectId);
      expect(after.available.map((one) => one.code)).toContain("de");
    });

    it("removes a failed language", async () => {
      const { projectId, timeline } = await demo();
      const row = await languageRow(projectId, "failed", demoFingerprint(timeline), { error: "It broke." });
      expect((await discard(projectId)).statusCode).toBe(200);
      expect(await prisma.videoLanguage.findUnique({ where: { id: row.id } })).toBeNull();
    });

    it("keeps a made language when its update in review is discarded: ready, out of date, files kept", async () => {
      const { projectId, timeline } = await demo();
      const videoKey = await stored("v-de.mp4", "video de");
      const row = await languageRow(projectId, "review", demoFingerprint(timeline), { videoKey });

      const response = await discard(projectId);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ language: { status: "ready", outOfDate: true } });
      expect(await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        status: "ready",
        videoKey,
      });
      expect(await storage.exists(videoKey)).toBe(true);
    });

    it("keeps a made demo language with only its voice when its update in review is discarded", async () => {
      const { projectId, timeline } = await demo();
      const row = await languageRow(projectId, "review", demoFingerprint(timeline));
      const audioKey = await stored("v-de.mp3", "voice de", `lang-${row.id.replace(/-/g, "")}`);
      await prisma.videoAsset.create({
        data: { projectId, key: audioKey, filename: "v-de.mp3", mimeType: "audio/mpeg", sizeBytes: 8n, kind: "voice" },
      });
      await prisma.videoLanguage.update({ where: { id: row.id }, data: { audioKey } });

      const response = await discard(projectId);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ language: { status: "ready", outOfDate: true } });
      expect(await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        status: "ready",
        audioKey,
      });
      expect(await prisma.videoAsset.count({ where: { projectId, key: audioKey } })).toBe(1);
      expect(await storage.exists(audioKey)).toBe(true);
    });

    it("refuses a language being made and a ready one", async () => {
      const { projectId, timeline } = await demo();
      for (const [status, extra] of [
        ["translating", {}],
        ["voicing", {}],
        ["revoicing", {}],
        ["ready", {}],
      ] as const) {
        const row = await languageRow(projectId, status, demoFingerprint(timeline), extra);
        // A live job, so the listing does not settle it first.
        if (status !== "ready") {
          const live = await prisma.job.create({ data: { projectId, type: "translate", status: "queued" } });
          await prisma.videoLanguage.update({ where: { id: row.id }, data: { jobId: live.id } });
        }
        const response = await discard(projectId);
        expect([status, response.statusCode]).toEqual([status, 409]);
        expect(await prisma.videoLanguage.findUnique({ where: { id: row.id } })).not.toBeNull();
        await prisma.videoLanguage.delete({ where: { id: row.id } });
      }
    });
  });

  it("zips every ready language's files under English names", async () => {
    const { projectId, timeline } = await demo();
    const fingerprint = demoFingerprint(timeline);
    const files = async (code: string) => ({
      videoKey: await stored(`v-${code}.mp4`, `video ${code}`),
      vttKey: await stored(`s-${code}.vtt`, `WEBVTT ${code}`),
      srtKey: await stored(`s-${code}.srt`, `1 ${code}`),
      scriptKey: await stored(`t-${code}.txt`, `script ${code}`),
    });
    for (const [code, status] of [
      ["de", "ready"],
      ["ar", "ready"],
      // Being revoiced: still has the files it was ready with.
      ["fr", "revoicing"],
    ]) {
      await prisma.videoLanguage.create({
        data: {
          projectId,
          language: code,
          status,
          sourceFingerprint: fingerprint,
          ...(await files(code)),
          ...(code === "de" ? { audioKey: await stored("a-de.mp3", "audio de") } : {}),
        },
      });
    }
    // Not ready: left out.
    await prisma.videoLanguage.create({
      data: {
        projectId,
        language: "ja",
        status: "review",
        sourceFingerprint: fingerprint,
        ...(await files("ja")),
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/api/projects/${projectId}/languages/download.zip`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/zip");
    expect(response.headers["content-disposition"]).toContain("Acme-demo-languages.zip");
    const entries = unzipSync(new Uint8Array(response.rawPayload)) as Record<string, Uint8Array>;
    expect(Object.keys(entries).sort()).toEqual([
      "Acme-demo-Arabic.mp4",
      "Acme-demo-Arabic.srt",
      "Acme-demo-Arabic.txt",
      "Acme-demo-Arabic.vtt",
      "Acme-demo-French.mp4",
      "Acme-demo-French.srt",
      "Acme-demo-French.txt",
      "Acme-demo-French.vtt",
      "Acme-demo-German.mp3",
      "Acme-demo-German.mp4",
      "Acme-demo-German.srt",
      "Acme-demo-German.txt",
      "Acme-demo-German.vtt",
    ]);
    expect(new TextDecoder().decode(entries["Acme-demo-Arabic.vtt"])).toBe("WEBVTT ar");
  });

  describe("the signed zip link", () => {
    const ready = async () => {
      const { projectId, timeline } = await demo();
      await prisma.videoLanguage.create({
        data: {
          projectId,
          language: "de",
          status: "ready",
          sourceFingerprint: demoFingerprint(timeline),
          videoKey: await stored("v-de.mp4", "video de"),
        },
      });
      return { projectId };
    };

    it("is issued and downloads the zip without a session", async () => {
      const { projectId } = await ready();
      const issued = await app.inject({
        method: "GET",
        url: `/api/projects/${projectId}/languages/download-link`,
      });
      expect(issued.statusCode).toBe(200);
      const { url, expiresAt } = issued.json() as { url: string; expiresAt: string };
      expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

      // No session: the signature is the whole of the permission.
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe("application/zip");
      const entries = unzipSync(new Uint8Array(response.rawPayload)) as Record<string, Uint8Array>;
      expect(Object.keys(entries)).toEqual(["Acme-demo-German.mp4"]);
    });

    it("is refused tampered with, for another project, or expired", async () => {
      const { projectId } = await ready();
      const { url } = signZipLink(projectId, undefined);
      const tampered = url.replace(/signature=([^&])/, (_, first: string) => `signature=${first === "A" ? "B" : "A"}`);
      expect((await app.inject({ method: "GET", url: tampered })).statusCode).toBe(403);

      const other = await ready();
      const moved = url.replace(projectId, other.projectId);
      expect((await app.inject({ method: "GET", url: moved })).statusCode).toBe(403);

      const expired = signZipLink(projectId, undefined, Date.now() - 10 * 60 * 1000).url;
      const refused = await app.inject({ method: "GET", url: expired });
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({
        code: "invalid_link",
        error: "This download link has expired. Ask for the download again.",
      });
    });

    it("is not issued when nothing is ready", async () => {
      const { projectId: empty } = await demo();
      const nothing = await app.inject({
        method: "GET",
        url: `/api/projects/${empty}/languages/download-link`,
      });
      expect(nothing.statusCode).toBe(404);
      expect((nothing.json() as { code: string }).code).toBe("nothing_ready");
    });
  });

  it("zips a ready demo language that has its voice, subtitles and script but no exported video yet", async () => {
    const { projectId, timeline } = await demo();
    await language(projectId, "ready", demoFingerprint(timeline), {
      audioKey: await stored("a-de.mp3", "audio de"),
      vttKey: await stored("s-de.vtt", "WEBVTT de"),
      srtKey: await stored("s-de.srt", "1 de"),
      scriptKey: await stored("t-de.txt", "script de"),
    });
    const issued = await app.inject({
      method: "GET",
      url: `/api/projects/${projectId}/languages/download-link`,
    });
    expect(issued.statusCode).toBe(200);
    const response = await app.inject({ method: "GET", url: (issued.json() as { url: string }).url });
    expect(response.statusCode).toBe(200);
    expect(Object.keys(unzipSync(new Uint8Array(response.rawPayload))).sort()).toEqual([
      "Acme-demo-German.mp3",
      "Acme-demo-German.srt",
      "Acme-demo-German.txt",
      "Acme-demo-German.vtt",
    ]);
  });

  describe("depth", () => {
    it("offers the whole video only to a language that supports it", async () => {
      const { projectId } = await demo();
      const listing = await list(projectId);
      const de = listing.available.find((one) => one.code === "de")!;
      const hi = listing.available.find((one) => one.code === "hi")!;
      expect(de.wholeVideo).toBe(true);
      expect(hi.wholeVideo).toBe(false);
      expect(listing).not.toHaveProperty("masterReady");
    });

    it("makes Hindi at voice even when the whole video is asked for", async () => {
      const { projectId } = await demo();
      const res = await make(projectId, { languages: ["hi", "de"], review: true, depth: "video" });
      expect(res.statusCode).toBe(202);
      const rows = await prisma.videoLanguage.findMany({ where: { projectId } });
      expect(rows.find((r) => r.language === "hi")).toMatchObject({ depth: "voice" });
      expect(rows.find((r) => r.language === "de")).toMatchObject({ depth: "video" });
      const views = (res.json() as { languages: { code: string; depth: string }[] }).languages;
      expect(Object.fromEntries(views.map((one) => [one.code, one.depth]))).toEqual({ hi: "voice", de: "video" });
    });

    it("makes a failed whole-video language again at the whole video unless told otherwise", async () => {
      const { projectId, timeline } = await demo();
      await language(projectId, "failed", demoFingerprint(timeline), { depth: "video", error: "It broke." });
      expect((await make(projectId, { languages: ["de"], review: true })).statusCode).toBe(202);
      const again = await prisma.videoLanguage.findFirstOrThrow({ where: { projectId, language: "de" } });
      expect(again).toMatchObject({ status: "translating", depth: "video" });
    });

    it("needs no exported master to make a demo's languages", async () => {
      const { projectId } = await demo();
      expect((await make(projectId, { languages: ["fr"], review: true })).statusCode).toBe(202);
    });

    it("raises a current voice language to the whole video, and nothing else", async () => {
      const { projectId, timeline } = await demo();
      const row = await language(projectId, "ready", demoFingerprint(timeline), {
        audioKey: await stored("a-de.mp3", "audio de"),
      });
      const update = (body: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: `/api/projects/${projectId}/languages/de/update`,
          payload: body,
        });
      // Up to date and staying at voice: nothing to do.
      expect((await update({ depth: "voice" })).json()).toMatchObject({ code: "not_out_of_date" });
      const raised = await update({ depth: "video" });
      expect(raised.statusCode).toBe(202);
      const saved = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      // The row keeps the depth its files were made at; the job carries the new one.
      expect(saved).toMatchObject({ status: "translating", depth: "voice" });
      expect((await prisma.job.findUniqueOrThrow({ where: { id: saved.jobId! } })).payload).toEqual({
        languageId: row.id,
        review: true,
        depth: "video",
      });

      // Its job dies: back to ready with its voice-only files, still at voice.
      await prisma.job.update({ where: { id: saved.jobId! }, data: { status: "failed" } });
      const view = (await list(projectId)).languages.find((one) => one.code === "de") as View & { depth: string };
      expect(view).toMatchObject({ status: "ready", depth: "voice" });
      expect(await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        status: "ready",
        depth: "voice",
      });
    });

    it("offers a made voice language the whole video, only where its language supports it", async () => {
      const { projectId, timeline } = await demo();
      await language(projectId, "ready", demoFingerprint(timeline), { audioKey: await stored("a-de.mp3", "de") });
      await prisma.videoLanguage.create({
        data: {
          projectId,
          language: "hi",
          status: "ready",
          sourceFingerprint: demoFingerprint(timeline),
          audioKey: await stored("a-hi.mp3", "hi"),
        },
      });
      type Row = View & { canRaise: boolean };
      const rowOf = async (code: string) => (await list(projectId)).languages.find((one) => one.code === code) as Row;
      expect((await rowOf("de")).canRaise).toBe(true);
      expect((await rowOf("hi")).canRaise).toBe(false);
      // Raised: a video language is not offered it again.
      await prisma.videoLanguage.updateMany({ where: { projectId, language: "de" }, data: { depth: "video" } });
      expect((await rowOf("de")).canRaise).toBe(false);
    });
  });

  describe("text edits", () => {
    const texts = [
      {
        id: "head:t1",
        kind: "card",
        english: "Acme in two minutes",
        text: "Acme in 2 Min",
        edited: false,
        runsLong: false,
      },
    ];
    const patch = (projectId: string, payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url: `/api/projects/${projectId}/languages/de`, payload });

    it("saves a text edit while ready, and refuses one while voicing", async () => {
      const { projectId, timeline } = await demo();
      const exportKey = await stored("export-de.mp4", "exported", "lang-export");
      await prisma.videoAsset.create({
        data: { projectId, key: exportKey, filename: "e.mp4", mimeType: "video/mp4", sizeBytes: 8n, kind: "render" },
      });
      const ready = await language(projectId, "ready", demoFingerprint(timeline), {
        depth: "video",
        texts,
        videoKey: exportKey,
      });
      const ok = await patch(projectId, { texts: [{ id: "head:t1", text: "Acme in zwei Minuten" }] });
      expect(ok.statusCode).toBe(200);
      // The export drew the old words: it is cleared and its file removed.
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: ready.id } })).videoKey).toBeNull();
      expect(await prisma.videoAsset.count({ where: { key: exportKey } })).toBe(0);
      expect(await storage.exists(exportKey)).toBe(false);
      expect(
        (
          (await prisma.videoLanguage.findUniqueOrThrow({ where: { id: ready.id } })).texts as {
            text: string;
            edited: boolean;
          }[]
        )[0],
      ).toMatchObject({ text: "Acme in zwei Minuten", edited: true });
      expect((ok.json() as { language: { texts: { text: string }[] } }).language.texts[0].text).toBe(
        "Acme in zwei Minuten",
      );
      expect(await prisma.job.count({ where: { projectId, status: "queued" } })).toBe(0);
      await prisma.videoLanguage.update({ where: { id: ready.id }, data: { status: "voicing" } });
      const refused = await patch(projectId, { texts: [{ id: "head:t1", text: "x" }] });
      expect(refused.statusCode).toBe(409);
    });

    it("flags a text past its limit, refuses an unknown one, and refuses text on a voice-only language", async () => {
      const { projectId, timeline } = await demo();
      const row = await language(projectId, "review", demoFingerprint(timeline), { depth: "video", texts });
      expect((await patch(projectId, { texts: [{ id: "head:nope", text: "x" }] })).statusCode).toBe(400);
      expect((await patch(projectId, {})).statusCode).toBe(400);
      expect((await patch(projectId, { texts: [{ id: "head:t1", text: "Lang ".repeat(20) }] })).statusCode).toBe(200);
      expect(
        ((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).texts as { runsLong: boolean }[])[0]
          .runsLong,
      ).toBe(true);
      await prisma.videoLanguage.update({ where: { id: row.id }, data: { depth: "voice" } });
      expect((await patch(projectId, { texts: [{ id: "head:t1", text: "Kurz" }] })).json()).toMatchObject({
        code: "not_editable",
      });
    });
  });

  describe("a language's browser export", () => {
    it("stores the upload as the language's video, free, leaving the English exports alone", async () => {
      const { projectId, timeline } = await demo();
      await prisma.project.update({ where: { id: projectId }, data: { status: "ready" } });
      const lang = await language(projectId, "ready", demoFingerprint(timeline));
      const before = await prisma.renderJob.count({ where: { projectId } });
      const res = await uploadRender(projectId, { language: "de" });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ language: "de", filename: "Acme-demo-German.mp4", durationSeconds: 30 });
      const saved = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: lang.id } });
      expect(saved.videoKey?.startsWith(`${languageKeyPrefix(lang.id)}/`)).toBe(true);
      expect(await storage.exists(saved.videoKey!)).toBe(true);
      expect(await prisma.videoAsset.count({ where: { projectId, key: saved.videoKey!, kind: "render" } })).toBe(1);
      expect(await prisma.renderJob.count({ where: { projectId } })).toBe(before);
      expect(await prisma.renderOutput.count({ where: { renderJob: { projectId } } })).toBe(0);
      expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).status).toBe("ready");
    });

    it("refuses an upload for a language that is being made again, keeping nothing of it", async () => {
      const { projectId, timeline } = await demo();
      const lang = await language(projectId, "translating", demoFingerprint(timeline));
      const res = await uploadRender(projectId, { language: "de" });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: "not_ready" });
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: lang.id } })).videoKey).toBeNull();
      expect(await prisma.videoAsset.count({ where: { projectId } })).toBe(0);
    });

    it("refuses a language the video does not have", async () => {
      const { projectId } = await demo();
      expect((await uploadRender(projectId, { language: "fr" })).statusCode).toBe(404);
      expect(await prisma.videoAsset.count({ where: { projectId } })).toBe(0);
    });

    it("discards the upload when the language moves while it uploads", async () => {
      const { projectId, timeline } = await demo();
      const lang = await language(projectId, "ready", demoFingerprint(timeline));
      // The language is made again between the check and the write.
      const create = prisma.videoAsset.create.bind(prisma.videoAsset);
      const spy = vi.spyOn(prisma.videoAsset, "create").mockImplementationOnce((async (args: never) => {
        await prisma.videoLanguage.update({ where: { id: lang.id }, data: { status: "translating" } });
        return create(args);
      }) as never);
      try {
        const res = await uploadRender(projectId, { language: "de" });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ code: "language_moved" });
      } finally {
        spy.mockRestore();
        // Prisma answers a model's methods through a proxy, and a restored spy
        // leaves `create` undefined on it; Prisma's own goes back in its place.
        if (typeof prisma.videoAsset.create !== "function") {
          Object.defineProperty(prisma.videoAsset, "create", { value: create, configurable: true, writable: true });
        }
      }
      expect(typeof prisma.videoAsset.create).toBe("function");
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: lang.id } })).videoKey).toBeNull();
      expect(await prisma.videoAsset.count({ where: { projectId } })).toBe(0);
    });

    it("is tied to the language it was rendered from: refused once the language has changed since", async () => {
      const { projectId, timeline } = await demo();
      const lang = await language(projectId, "ready", demoFingerprint(timeline));
      const revisionOf = async () =>
        ((await list(projectId)).languages.find((one) => one.code === "de") as View & { revision: string }).revision;
      const before = await revisionOf();
      expect(before).toBe(lang.updatedAt.toISOString());

      // A revoice lands while the render runs: the row is not what was rendered.
      await prisma.videoLanguage.update({ where: { id: lang.id }, data: { error: null } });
      const stale = await uploadRender(projectId, { language: "de", rendered: before });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({ code: "language_moved" });
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: lang.id } })).videoKey).toBeNull();
      expect(await prisma.videoAsset.count({ where: { projectId } })).toBe(0);

      // Rendered from the language as it now is: taken.
      const fresh = await uploadRender(projectId, { language: "de", rendered: await revisionOf() });
      expect(fresh.statusCode).toBe(201);
    });

    it("removes the stored file when its asset row cannot be written", async () => {
      const { projectId, timeline } = await demo();
      const lang = await language(projectId, "ready", demoFingerprint(timeline));
      const create = prisma.videoAsset.create.bind(prisma.videoAsset);
      const spy = vi.spyOn(prisma.videoAsset, "create").mockRejectedValueOnce(new Error("the database went away"));
      try {
        expect((await uploadRender(projectId, { language: "de" })).statusCode).toBe(500);
      } finally {
        spy.mockRestore();
        if (typeof prisma.videoAsset.create !== "function") {
          Object.defineProperty(prisma.videoAsset, "create", { value: create, configurable: true, writable: true });
        }
      }
      const folder = join(process.env.LOCAL_STORAGE_PATH!, languageKeyPrefix(lang.id));
      expect(await readdir(folder).catch(() => [])).toEqual([]);
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: lang.id } })).videoKey).toBeNull();
    });

    it("replaces the previous language video and removes its file", async () => {
      const { projectId, timeline } = await demo();
      const old = await stored("old-de.mp4", "old video");
      await prisma.videoAsset.create({
        data: { projectId, key: old, filename: "old-de.mp4", mimeType: "video/mp4", sizeBytes: 9n, kind: "render" },
      });
      const lang = await language(projectId, "ready", demoFingerprint(timeline), { videoKey: old });
      expect((await uploadRender(projectId, { language: "de" })).statusCode).toBe(201);
      const saved = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: lang.id } });
      expect(saved.videoKey).not.toBe(old);
      expect(await prisma.videoAsset.count({ where: { key: old } })).toBe(0);
      expect(await storage.exists(old)).toBe(false);
    });

    it("still takes an English export as a render", async () => {
      const { projectId } = await demo();
      const res = await uploadRender(projectId, {});
      expect(res.statusCode).toBe(201);
      expect(await prisma.renderJob.count({ where: { projectId } })).toBe(1);
    });
  });

  describe("a remake of a made language", () => {
    /** Two lines as the voice job leaves them: each names its clip. */
    const voiced = (projectId: string) =>
      Promise.all(
        lines(false).map(async (line) => ({
          ...line,
          clipKey: await stored(`${line.id}.mp3`, `clip ${line.id}`, `lang-clips-${projectId.slice(0, 8)}`),
          clipSeconds: 2,
        })),
      );
    const texts = [
      {
        id: "head:t1",
        kind: "card",
        english: "Acme in two minutes",
        text: "Acme in 2 Min",
        edited: false,
        runsLong: false,
      },
    ];
    type Stored = { lines: { clipKey?: string }[]; texts: unknown[]; depth: string; made: unknown };
    const update = (projectId: string, payload: Record<string, unknown> = {}) =>
      app.inject({ method: "POST", url: `/api/projects/${projectId}/languages/de/update`, payload });
    /** What its translation writes when it lands: new, unvoiced lines, and texts and depth for a whole video. */
    const translated = (id: string, fingerprint: string, depth: "voice" | "video") =>
      prisma.videoLanguage.update({
        where: { id },
        data: {
          status: "review",
          lines: lines(false),
          depth,
          texts: depth === "video" ? texts : [],
          sourceFingerprint: fingerprint,
        },
      });

    it("puts a raised language back as it was when its review is discarded: voiced, current and exportable", async () => {
      const { projectId, timeline } = await demo();
      const fingerprint = demoFingerprint(timeline);
      const exportKey = await stored("export-de.mp4", "exported", "lang-export");
      await prisma.videoAsset.create({
        data: { projectId, key: exportKey, filename: "e.mp4", mimeType: "video/mp4", sizeBytes: 8n, kind: "render" },
      });
      const clips = await voiced(projectId);
      const row = await language(projectId, "ready", fingerprint, {
        audioKey: await stored("a-de.mp3", "voice de"),
        videoKey: exportKey,
        lines: clips,
      });

      expect((await update(projectId, { depth: "video" })).statusCode).toBe(202);
      expect((await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })).made).toMatchObject({
        depth: "voice",
        sourceFingerprint: fingerprint,
      });
      await translated(row.id, fingerprint, "video");
      // A text edit in review is of the draft, not of the version the export drew.
      const edit = await app.inject({
        method: "PATCH",
        url: `/api/projects/${projectId}/languages/de`,
        payload: { texts: [{ id: "head:t1", text: "Acme in zwei Minuten" }] },
      });
      expect(edit.statusCode).toBe(200);

      const discarded = await app.inject({
        method: "DELETE",
        url: `/api/projects/${projectId}/languages/de`,
      });
      expect(discarded.statusCode).toBe(200);
      expect(discarded.json()).toMatchObject({
        language: { status: "ready", outOfDate: false, depth: "voice", texts: [], error: null },
      });
      const saved = (await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })) as unknown as Stored & {
        sourceFingerprint: string;
        videoKey: string | null;
      };
      expect(saved.lines.map((line) => line.clipKey)).toEqual(clips.map((line) => line.clipKey));
      expect(saved).toMatchObject({
        depth: "voice",
        texts: [],
        made: null,
        sourceFingerprint: fingerprint,
        videoKey: exportKey,
      });
      expect((discarded.json() as { language: { cues: unknown[] } }).language.cues.length).toBeGreaterThan(0);
      // Current, so it exports.
      expect((await uploadRender(projectId, { language: "de" })).statusCode).toBe(201);
    });

    it("puts an out-of-date language back as it was when its remake's job dies: voiced, still out of date", async () => {
      const { projectId } = await demo();
      const clips = await voiced(projectId);
      const row = await language(projectId, "ready", "0000000000000000", {
        audioKey: await stored("a-de.mp3", "voice de"),
        lines: clips,
      });
      expect((await make(projectId, { languages: ["de"], review: false })).statusCode).toBe(202);
      const remaking = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      expect(remaking.made).toMatchObject({ sourceFingerprint: "0000000000000000" });
      await prisma.job.update({ where: { id: remaking.jobId! }, data: { status: "failed" } });

      const view = (await list(projectId)).languages.find((one) => one.code === "de") as View & {
        error: string | null;
        canRemake: boolean;
      };
      expect(view).toMatchObject({ status: "ready", outOfDate: true, canRemake: true });
      expect(view.error).toMatch(/previous version is still here/);
      const saved = (await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })) as unknown as Stored & {
        sourceFingerprint: string;
      };
      expect(saved.lines.map((line) => line.clipKey)).toEqual(clips.map((line) => line.clipKey));
      expect(saved).toMatchObject({ made: null, sourceFingerprint: "0000000000000000" });
    });

    it("puts a raised language back current when its job dies in review's place, and keeps the record through review", async () => {
      const { projectId, timeline } = await demo();
      const fingerprint = demoFingerprint(timeline);
      const clips = await voiced(projectId);
      const row = await language(projectId, "ready", fingerprint, {
        audioKey: await stored("a-de.mp3", "voice de"),
        lines: clips,
      });
      expect((await update(projectId, { depth: "video" })).statusCode).toBe(202);
      await translated(row.id, fingerprint, "video");
      // Approved: voicing, the record still kept.
      const approved = await app.inject({
        method: "POST",
        url: `/api/projects/${projectId}/languages/de/voice`,
      });
      expect(approved.statusCode).toBe(202);
      const voicing = await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } });
      expect(voicing.made).toMatchObject({ depth: "voice" });
      await prisma.job.update({ where: { id: voicing.jobId! }, data: { status: "failed" } });

      const view = (await list(projectId)).languages.find((one) => one.code === "de")!;
      expect(view).toMatchObject({ status: "ready", outOfDate: false, depth: "voice" });
      const saved = (await prisma.videoLanguage.findUniqueOrThrow({ where: { id: row.id } })) as unknown as Stored;
      expect(saved.lines.map((line) => line.clipKey)).toEqual(clips.map((line) => line.clipKey));
      expect(saved).toMatchObject({ depth: "voice", texts: [], made: null });
      expect((await uploadRender(projectId, { language: "de" })).statusCode).toBe(201);
    });
  });
});
