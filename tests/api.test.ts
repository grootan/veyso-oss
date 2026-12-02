import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "@veyso/api";
import { prisma } from "@veyso/database";
import { createStorage } from "@veyso/media";

/**
 * Route behaviour is checked through `app.inject`, so these run without binding
 * a port. The suites split by whether they need Postgres: validation, asset
 * serving and error shaping are exercised everywhere, while the CRUD suite is
 * skipped when no database is reachable so `pnpm test` still works on a laptop
 * that has not run `pnpm db:up`.
 */
const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app?.close();
  if (databaseReachable) await prisma.$disconnect();
});

describe("health", () => {
  it("reports liveness without touching the database", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "ok" });
  });

  it("reports readiness separately from liveness", async () => {
    const response = await app.inject({ method: "GET", url: "/ready" });
    // 503 when Postgres is down is the correct answer, not a test failure.
    expect([200, 503]).toContain(response.statusCode);
    if (response.statusCode === 200) {
      expect(response.json().providers).toHaveProperty("transcription");
    }
  });
});

describe("request validation", () => {
  it("rejects a project id that is not a uuid", async () => {
    const response = await app.inject({ method: "GET", url: "/api/projects/not-a-uuid" });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("validation_error");
  });

  it("rejects a project with no name", async () => {
    const response = await app.inject({ method: "POST", url: "/api/projects", payload: { name: "   " } });
    expect(response.statusCode).toBe(400);
  });

  it("rejects malformed JSON without leaking internals", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { "content-type": "application/json" },
      payload: "{ not json",
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.stringify(response.json())).not.toMatch(/at Object|node_modules|\/Users\//);
  });

  it("returns a structured 404 for an unknown route", async () => {
    const response = await app.inject({ method: "GET", url: "/api/nope" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "not_found" });
  });
});

describe("asset serving", () => {
  const traversals = [
    "/assets/../../etc/passwd",
    "/assets/..%2f..%2fetc%2fpasswd",
    "/assets/%2e%2e%2f%2e%2e%2fetc%2fpasswd",
    "/assets//etc/passwd",
  ];

  for (const url of traversals) {
    it(`refuses ${url}`, async () => {
      const response = await app.inject({ method: "GET", url });
      // Rejected as invalid or simply not found — never a file outside storage.
      expect([400, 404]).toContain(response.statusCode);
      expect(response.body).not.toMatch(/root:/);
    });
  }

  it("404s a well-formed key that does not exist", async () => {
    const response = await app.inject({ method: "GET", url: "/assets/source/does-not-exist.mp4" });
    expect(response.statusCode).toBe(404);
  });
});

describe.skipIf(!databaseReachable)("project lifecycle", () => {
  const created: string[] = [];

  afterAll(async () => {
    if (created.length > 0) await prisma.project.deleteMany({ where: { id: { in: created } } });
  });

  const createProject = async (name: string) => {
    const response = await app.inject({ method: "POST", url: "/api/projects", payload: { name } });
    expect(response.statusCode).toBe(201);
    const id = response.json().id as string;
    created.push(id);
    return id;
  };

  it("creates a project and lists it", async () => {
    const id = await createProject("Test project");
    const list = await app.inject({ method: "GET", url: "/api/projects" });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { id: string }[]).some((project) => project.id === id)).toBe(true);
  });

  it("reports pipeline status with nothing done yet", async () => {
    const id = await createProject("Status project");
    const response = await app.inject({ method: "GET", url: `/api/projects/${id}/status` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "draft", completedSteps: [] });
  });

  it("404s a transcript, script or timeline that does not exist yet", async () => {
    const id = await createProject("Empty project");
    for (const path of ["transcript", "script", "timeline", "output"]) {
      const response = await app.inject({ method: "GET", url: `/api/projects/${id}/${path}` });
      expect(response.statusCode).toBe(404);
    }
  });

  it("refuses to render before a timeline exists", async () => {
    const id = await createProject("No timeline");
    const response = await app.inject({ method: "POST", url: `/api/projects/${id}/render`, payload: {} });
    expect(response.statusCode).toBe(409);
  });

  it("stores a valid timeline and refuses an invalid one", async () => {
    const id = await createProject("Timeline project");

    const invalid = await app.inject({
      method: "PUT",
      url: `/api/projects/${id}/timeline`,
      payload: { timeline: { sections: {} } },
    });
    expect(invalid.statusCode).toBe(400);

    const valid = await app.inject({
      method: "PUT",
      url: `/api/projects/${id}/timeline`,
      payload: {
        timeline: {
          sections: { body: { id: "body", type: "body", assetKey: "source/a.mp4", duration: 12 } },
        },
      },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toMatchObject({ saved: true, version: 1, durationSeconds: 12 });

    // A second save is a new version and leaves a revision behind.
    const again = await app.inject({
      method: "PUT",
      url: `/api/projects/${id}/timeline`,
      payload: {
        timeline: { sections: { body: { id: "body", type: "body", assetKey: "source/a.mp4", duration: 14 } } },
      },
    });
    expect(again.json().version).toBe(2);

    const revisions = await app.inject({ method: "GET", url: `/api/projects/${id}/timeline/revisions` });
    expect((revisions.json() as unknown[]).length).toBe(2);
  });

  it("rejects an upload that is not a video", async () => {
    const id = await createProject("Upload project");
    const boundary = "----veysoboundary";
    const payload = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="notes.txt"',
      "Content-Type: text/plain",
      "",
      "definitely not a video",
      `--${boundary}--`,
      "",
    ].join("\r\n");

    const response = await app.inject({
      method: "POST",
      url: `/api/projects/${id}/upload`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/Unsupported file type/);
  });

  it("rejects a card image that is not an image", async () => {
    const id = await createProject("Card image project");
    const boundary = "----veysoboundary";
    const payload = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="clip.mp4"',
      "Content-Type: video/mp4",
      "",
      "not an image",
      `--${boundary}--`,
      "",
    ].join("\r\n");

    const response = await app.inject({
      method: "POST",
      url: `/api/projects/${id}/images`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/Unsupported file type/);
  });

  it("stores a card image and hands back a key the asset route serves", async () => {
    const id = await createProject("Card image project");
    const boundary = "----veysoboundary";
    // The eight bytes of a PNG signature: enough to be a real file on disk
    // without carrying a fixture around.
    const payload = Buffer.concat([
      Buffer.from(
        [
          `--${boundary}`,
          'Content-Disposition: form-data; name="file"; filename="logo.png"',
          "Content-Type: image/png",
          "",
          "",
        ].join("\r\n"),
      ),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const response = await app.inject({
      method: "POST",
      url: `/api/projects/${id}/images`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(response.statusCode).toBe(201);

    const { key } = response.json() as { key: string };
    expect(key).toMatch(/^image\//);

    // The point of the key is that the timeline can point at it, so the asset
    // route has to serve it back.
    const served = await app.inject({ method: "GET", url: `/assets/${key}` });
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toBe("image/png");

    const row = await prisma.videoAsset.findUnique({ where: { key } });
    expect(row?.kind).toBe("image");

    // The suite writes into the real storage root, so put the byte back.
    await createStorage().delete(key);
  });

  it("deletes a project and everything hanging off it", async () => {
    const id = await createProject("Doomed project");

    // Give it the rows a real project accumulates, so the cascade is exercised
    // rather than a bare Project row.
    await prisma.videoAsset.create({
      data: {
        projectId: id,
        key: `source/${id}-clip.mp4`,
        filename: "clip.mp4",
        mimeType: "video/mp4",
        sizeBytes: BigInt(10),
        kind: "source",
      },
    });
    await prisma.transcript.create({ data: { projectId: id, provider: "mock", text: "hello" } });
    await prisma.action.create({ data: { projectId: id, timestamp: 1, type: "click", source: "metadata" } });

    const response = await app.inject({ method: "DELETE", url: `/api/projects/${id}` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ deleted: true, assetsTotal: 1 });

    expect(await prisma.project.findUnique({ where: { id } })).toBeNull();
    // The cascade has to take the children with it, or the next list query
    // trips over rows pointing at a project that no longer exists.
    expect(await prisma.videoAsset.count({ where: { projectId: id } })).toBe(0);
    expect(await prisma.transcript.count({ where: { projectId: id } })).toBe(0);
    expect(await prisma.action.count({ where: { projectId: id } })).toBe(0);

    created.splice(created.indexOf(id), 1);
  });

  it("removes the media from disk, not just the rows", async () => {
    const id = await createProject("Disk project");
    const storage = createStorage();

    const stored = await storage.upload({
      filename: "recording.mp4",
      source: new TextEncoder().encode("pretend this is a video"),
      prefix: "source",
    });
    await prisma.videoAsset.create({
      data: {
        projectId: id,
        key: stored.key,
        filename: "recording.mp4",
        mimeType: "video/mp4",
        sizeBytes: BigInt(stored.sizeBytes),
        kind: "source",
      },
    });
    expect(await storage.exists(stored.key)).toBe(true);

    const response = await app.inject({ method: "DELETE", url: `/api/projects/${id}` });
    expect(response.json()).toMatchObject({ assetsRemoved: 1 });

    // Leaving the file behind would quietly fill the disk with media nothing
    // references — a recording is tens of megabytes.
    expect(await storage.exists(stored.key)).toBe(false);

    created.splice(created.indexOf(id), 1);
  });

  it("404s when deleting something that is already gone", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: "/api/projects/00000000-0000-4000-8000-000000000000",
    });
    expect(response.statusCode).toBe(404);
  });

  it("404s for a project that does not exist", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/projects/00000000-0000-4000-8000-000000000000",
    });
    expect(response.statusCode).toBe(404);
  });
});

/**
 * A font someone uploaded has to reach the renderer, which is handed a timeline
 * and nothing else — so the route's job is to store the file and hand back the
 * family name the card will ask for. The extension is checked as well as the
 * mime type: browsers disagree about what a woff2 is, and several send
 * `application/octet-stream`, so trusting the mime type alone would either
 * turn away real fonts or wave through anything at all.
 */
describe.skipIf(!databaseReachable)("card fonts", () => {
  const boundary = "----veysofonttest";

  const body = (filename: string, contentType: string, bytes: Buffer) =>
    Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
          `Content-Type: ${contentType}\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

  let projectId = "";

  beforeAll(async () => {
    const created = await app.inject({ method: "POST", url: "/api/projects", payload: { name: "Font upload test" } });
    projectId = created.json().id;
  });

  afterAll(async () => {
    if (projectId) await prisma.project.delete({ where: { id: projectId } }).catch(() => undefined);
  });

  it("stores a real font and names the family the card should ask for", async () => {
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile("packages/remotion/node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2");

    const response = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/fonts`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body("Ezto-Brand.woff2", "font/woff2", bytes),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ family: "Ezto Brand", filename: "Ezto-Brand.woff2" });
    expect(response.json().url).toMatch(/^\/assets\//);
  });

  it("turns away something that is not a font, whatever it calls itself", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/fonts`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body("payload.svg", "font/woff2", Buffer.from("<svg/>")),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("validation_error");
    expect(JSON.stringify(response.json())).toMatch(/Unsupported font file/);
  });
});
