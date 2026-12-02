import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildServer } from "@veyso/api";
import { prisma } from "@veyso/database";
import { launchTemplates } from "@veyso/core";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

const reachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

/**
 * A launch film made from a website wears that site's colours and logo, read
 * from its stylesheets as the brand kit's reader does, for that film only.
 */
const PAGE = `<html><head>
  <title>Dashrendr</title>
  <link rel="stylesheet" href="/app.css">
</head><body><h1>Customer analytics your users will actually use.</h1></body></html>`;
// The brand colour only in the stylesheet, where most sites keep it.
const CSS = `body{background:#ffffff;color:#10151c;font-family:Manrope,sans-serif}.btn{background:#6d28d9}.btn2{background:#6d28d9}.link{color:#6d28d9}`;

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

describe.skipIf(!reachable)("a launch film made from a website", () => {
  it("is drawn in the site's stylesheet colours, with its name as a wordmark when it has no logo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith("/app.css"))
          return new Response(CSS, { status: 200, headers: { "content-type": "text/css" } });
        if (url.endsWith(".ico") || url.includes("favicon")) return new Response("", { status: 404 });
        return new Response(PAGE, { status: 200, headers: { "content-type": "text/html" } });
      }),
    );

    const response = await app.inject({
      method: "POST",
      url: "/api/launch-video",
      payload: { website: "dashrendr.com" },
    });
    expect(response.statusCode, response.body).toBe(202);
    const started = response.json() as { projectId: string; jobId: string; logo: string };
    projects.push(started.projectId);

    const job = await prisma.job.findUniqueOrThrow({ where: { id: started.jobId } });
    const payload = job.payload as { colors: { accent: string; background: string }; logo: { kind: string } };
    expect(payload.colors.accent).toBe("#6d28d9");
    expect(payload.colors.background).toBe("#ffffff");
    expect(payload.logo.kind).toBe("wordmark");
    expect(started.logo).toBe("wordmark");

    // In the site's typeface, which we bundle, and a look drawn in its colours.
    const full = job.payload as { siteFont?: string; colors: { accentAlt?: string }; templateId: string };
    expect(full.siteFont).toBe("Manrope");
    expect(full.colors.accentAlt).toMatch(/^#[0-9a-f]{6}$/);
    expect(launchTemplates.find((one) => one.id === full.templateId)?.brandColours).toBe(true);
  });
});

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200"><rect width="200" height="200" fill="#0e7c66"/></svg>`;
const chosenColors = { accent: "#0e7c66", accentAlt: "#7d2ae8", background: "#101010", text: "#fafafa" };
/** The shape storeBrandLogo produces, naming no file. */
const missingLogoKey = "brand/00000000-0000-4000-8000-000000000000-logo-00000000-0000-4000-8000-000000000001.svg";

function serveSite() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/app.css")) return new Response(CSS, { status: 200, headers: { "content-type": "text/css" } });
      if (url.endsWith(".ico") || url.includes("favicon")) return new Response("", { status: 404 });
      return new Response(PAGE, { status: 200, headers: { "content-type": "text/html" } });
    }),
  );
}

async function startFromSite(body: object) {
  const response = await app.inject({ method: "POST", url: "/api/launch-video", payload: body });
  expect(response.statusCode, response.body).toBe(202);
  const started = response.json() as { projectId: string; jobId: string; logo: string };
  projects.push(started.projectId);
  const job = await prisma.job.findUniqueOrThrow({ where: { id: started.jobId } });
  return { started, payload: job.payload as Record<string, any> };
}

describe.skipIf(!reachable)("a launch film from a website, with its look changed", () => {
  it("wears an uploaded logo over the site's, keeping the site's colours", async () => {
    const uploaded = await app.inject({
      method: "POST",
      url: "/api/brand/logo",
      payload: { dataUri: `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}` },
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const { logoKey } = uploaded.json() as { logoKey: string };

    serveSite();
    const { started, payload } = await startFromSite({ website: "dashrendr.com", brand: { logoKey } });
    expect(payload.logo.kind).toBe("image");
    expect(started.logo).toBe("upload");
    expect(payload.colors.accent).toBe("#6d28d9");
  });

  it("is drawn in chosen colours over the site's", async () => {
    serveSite();
    const { started, payload } = await startFromSite({ website: "dashrendr.com", brand: { colors: chosenColors } });
    expect(payload.colors).toEqual(chosenColors);
    expect(started.logo).toBe("wordmark");
  });

  it("keeps the site's own mark when the uploaded key names nothing", async () => {
    serveSite();
    const { payload } = await startFromSite({ website: "dashrendr.com", brand: { logoKey: missingLogoKey } });
    // The site has no logo either, so its name stands in, as it would have anyway.
    expect(payload.logo.kind).toBe("wordmark");
  });

  it("refuses a misspelt key in what was changed", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/launch-video",
      payload: { website: "dashrendr.com", brand: { colours: chosenColors } },
    });
    expect(response.statusCode).toBe(400);
  });
});
