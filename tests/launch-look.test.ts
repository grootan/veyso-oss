import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildServer } from "@veyso/api";
import { prisma, readBrandKit } from "@veyso/database";
import { launchTemplates } from "@veyso/core";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

const reachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200"><rect width="200" height="200" fill="#0e7c66"/></svg>`;
const colors = { accent: "#0E7C66", accentAlt: "#7d2ae8", background: "#ffffff", text: "#10151c" };
const summary = "Canva is an online design tool for social posts, decks and print, used by teams.";

let app: FastifyInstance;
const projects: string[] = [];

beforeAll(async () => {
  app = await buildServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  if (reachable) await prisma.project.deleteMany({ where: { id: { in: projects } } });
  await app?.close();
});

/** The shape storeBrandLogo produces, naming no file. */
const missingLogoKey = "brand/00000000-0000-4000-8000-000000000000-logo-00000000-0000-4000-8000-000000000001.svg";

async function start(body: object) {
  const response = await app.inject({ method: "POST", url: "/api/launch-video", payload: body });
  expect(response.statusCode, response.body).toBe(202);
  const started = response.json() as { projectId: string; jobId: string; logo: string };
  projects.push(started.projectId);
  const job = await prisma.job.findUniqueOrThrow({ where: { id: started.jobId } });
  return { started, payload: job.payload as Record<string, any> };
}

describe.skipIf(!reachable)("a launch film from a summary, with its own look", () => {
  it("wears an uploaded logo and the four chosen colours", async () => {
    const uploaded = await app.inject({
      method: "POST",
      url: "/api/brand/logo",
      payload: { dataUri: `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}` },
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const { logoKey } = uploaded.json() as { logoKey: string };

    const { started, payload } = await start({
      name: "Canva",
      topic: summary,
      website: "canva.com",
      source: "ai",
      look: { kind: "upload", logoKey, colors },
    });

    expect(payload.logo.kind).toBe("image");
    expect(payload.colors).toEqual({ ...colors, accent: "#0e7c66" });
    expect(payload.pageSource).toBe("described");
    expect(payload.pageText).toBe(summary);
    expect(payload.website).toBe("https://canva.com");
    expect(started.logo).toBe("upload");
    expect(launchTemplates.find((one) => one.id === payload.templateId)?.brandColours).toBe(true);
  });

  it("falls back to a wordmark when the uploaded key names nothing, keeping the colours", async () => {
    const { payload } = await start({
      name: "Canva",
      topic: summary,
      look: { kind: "upload", logoKey: missingLogoKey, colors },
    });
    expect(payload.logo.kind).toBe("wordmark");
    expect(payload.colors.accent).toBe("#0e7c66");
  });

  it("sets the name as a wordmark in the kit's colours with no logo", async () => {
    const kit = await readBrandKit(null);
    const { payload } = await start({ name: "Canva", topic: summary, look: { kind: "none" } });
    expect(payload.logo).toMatchObject({ kind: "wordmark", text: "Canva" });
    expect(payload.colors.accent).toBe(kit.colors.accent);
  });

  it("is a summary with a website, not a site to read again", async () => {
    // The site is the one that refused us; reading it again would refuse again.
    const fetch = vi.fn(async () => new Response("blocked", { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    const { payload } = await start({ name: "Canva", topic: summary, website: "canva.com", look: { kind: "kit" } });
    expect(fetch).not.toHaveBeenCalled();
    expect(payload.pageSource).toBe("described");
  });

  it("refuses a look whose key is not a stored brand logo", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/launch-video",
      payload: { name: "Canva", topic: summary, look: { kind: "upload", logoKey: "renders/x.mp4", colors } },
    });
    expect(response.statusCode, response.body).toBe(400);
  });

  it("refuses a colour that is not a hex colour", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/launch-video",
      payload: {
        name: "Canva",
        topic: summary,
        look: { kind: "upload", logoKey: missingLogoKey, colors: { ...colors, accent: "red" } },
      },
    });
    expect(response.statusCode).toBe(400);
  });

  it("refuses a described body that fails its own checks, never reading its site", async () => {
    const fetch = vi.fn(async () => new Response("<html></html>", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    for (const body of [
      { name: "Canva", topic: "too short", website: "canva.com" },
      {
        name: "Canva",
        topic: summary,
        website: "canva.com",
        look: { kind: "upload", logoKey: missingLogoKey, colors: { ...colors, accent: "red" } },
      },
    ]) {
      const response = await app.inject({ method: "POST", url: "/api/launch-video", payload: body });
      expect(response.statusCode, response.body).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("describes a product with no look exactly as before, plus its source", async () => {
    const kit = await readBrandKit(null);
    const { payload } = await start({ name: "Acme", topic: "Acme pays your invoices on arrival." });
    expect(payload.website).toBe("");
    expect(payload.pageSource).toBe("described");
    expect(payload.colors.accent).toBe(kit.colors.accent);
  });
});

/**
 * A random style changes the look, never the length. With no style chosen the
 * length picker says "Default (52s)", and a draw that landed on the teaser
 * made a 16-second film the voice stretched to 19.
 */
describe.skipIf(!reachable)("the length of a launch film", () => {
  const teaser = launchTemplates.findIndex((one) => one.seconds !== undefined);

  it("is the default when the style was drawn, even if the draw is the teaser", async () => {
    expect(teaser).toBeGreaterThanOrEqual(0);
    vi.spyOn(Math, "random").mockReturnValue((teaser + 0.5) / launchTemplates.length);
    try {
      const { payload } = await start({ name: "Canva", topic: summary, look: { kind: "none" } });
      expect(payload.templateId).toBe(launchTemplates[teaser]!.id);
      expect(payload.seconds).toBe(52);
    } finally {
      vi.mocked(Math.random).mockRestore();
    }
  });

  it("is the style's own when the teaser was chosen", async () => {
    const chosen = launchTemplates[teaser]!;
    const { payload } = await start({ name: "Canva", topic: summary, look: { kind: "none" }, templateId: chosen.id });
    expect(payload.seconds).toBe(chosen.seconds);
  });

  it("is what was picked, whatever the style", async () => {
    const chosen = launchTemplates[teaser]!;
    const { payload } = await start({
      name: "Canva",
      topic: summary,
      look: { kind: "none" },
      templateId: chosen.id,
      seconds: 30,
    });
    expect(payload.seconds).toBe(30);
  });
});
