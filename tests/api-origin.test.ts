import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "@veyso/api";

/**
 * There is no login, so what keeps another website away from a self-hoster's
 * projects is this: no CORS grant for a page on another origin, no write from
 * one either, and no answer at all to a request addressed to a hostname the
 * install does not go by (DNS rebinding points evil.example at 127.0.0.1, and
 * then the browser calls it same-origin).
 *
 * `/api/projects/not-a-uuid` answers 400 without a database, so a 400 here
 * means "got past the gate".
 */
const ROUTE = "/api/projects/not-a-uuid";

let app: FastifyInstance | undefined;

async function serve(env: Record<string, string> = {}): Promise<FastifyInstance> {
  vi.stubEnv("CORS_ORIGIN", "");
  vi.stubEnv("ALLOWED_HOSTS", "");
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  app = await buildServer();
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.unstubAllEnvs();
});

describe("CORS", () => {
  it("grants nothing to a page on another website", async () => {
    const server = await serve();
    const simple = await server.inject({ method: "GET", url: ROUTE, headers: { origin: "https://evil.example" } });
    expect(simple.headers["access-control-allow-origin"]).toBeUndefined();

    const preflight = await server.inject({
      method: "OPTIONS",
      url: "/api/projects/00000000-0000-0000-0000-000000000000",
      headers: { origin: "https://evil.example", "access-control-request-method": "DELETE" },
    });
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("grants the browser extension", async () => {
    const server = await serve();
    const response = await server.inject({ method: "GET", url: ROUTE, headers: { origin: "chrome-extension://abc" } });
    expect(response.headers["access-control-allow-origin"]).toBe("chrome-extension://abc");

    const preflight = await server.inject({
      method: "OPTIONS",
      url: "/api/projects",
      headers: { origin: "chrome-extension://abc", "access-control-request-method": "POST" },
    });
    expect(preflight.headers["access-control-allow-origin"]).toBe("chrome-extension://abc");
  });

  it("grants the origins CORS_ORIGIN lists, and no others", async () => {
    const server = await serve({ CORS_ORIGIN: "https://a.example, https://b.example" });
    const listed = await server.inject({ method: "GET", url: ROUTE, headers: { origin: "https://b.example" } });
    expect(listed.headers["access-control-allow-origin"]).toBe("https://b.example");
    const other = await server.inject({ method: "GET", url: ROUTE, headers: { origin: "https://evil.example" } });
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
    const extension = await server.inject({ method: "GET", url: ROUTE, headers: { origin: "chrome-extension://abc" } });
    expect(extension.headers["access-control-allow-origin"]).toBe("chrome-extension://abc");
  });
});

describe("cross-site writes", () => {
  // A form post is a "simple" request: the browser sends it without asking,
  // and CORS only hides the answer. It must not run at all.
  it("refuses a write sent from another website", async () => {
    const server = await serve();
    const response = await server.inject({
      method: "POST",
      url: "/api/projects",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      payload: { name: "   " },
    });
    expect(response.statusCode).toBe(403);
  });

  it("lets the app, the extension and a listed origin write", async () => {
    const server = await serve({ CORS_ORIGIN: "https://a.example" });
    // nginx forwards Host without the port; the browser's Origin has it.
    for (const [origin, host] of [
      ["http://localhost:8080", "localhost"],
      ["http://localhost:5173", "localhost:3000"],
      ["http://127.0.0.1:8080", "127.0.0.1"],
      ["chrome-extension://abc", "localhost"],
      ["https://a.example", "localhost"],
    ] as const) {
      const response = await server.inject({
        method: "POST",
        url: "/api/projects",
        headers: { origin, host, "content-type": "application/json" },
        payload: { name: "   " },
      });
      expect(response.statusCode, origin).toBe(400);
    }
  });
});

describe("loopback names are one host", () => {
  // `pnpm dev` prints http://127.0.0.1:5173, and Vite's proxy (changeOrigin)
  // hands the API Host localhost:3000. Both are this machine.
  it("lets the Vite dev app write when Origin and Host name loopback differently", async () => {
    const server = await serve();
    for (const [origin, host] of [
      ["http://127.0.0.1:5173", "localhost:3000"],
      ["http://localhost:5173", "127.0.0.1:3000"],
      ["http://[::1]:5173", "localhost:3000"],
    ] as const) {
      const response = await server.inject({
        method: "POST",
        url: "/api/projects",
        headers: { origin, host, "content-type": "application/json" },
        payload: { name: "   " },
      });
      expect(response.statusCode, `${origin} -> ${host}`).toBe(400);
    }
  });

  it("still refuses another website writing to localhost", async () => {
    const server = await serve();
    const response = await server.inject({
      method: "POST",
      url: "/api/projects",
      headers: { origin: "https://evil.example", host: "localhost", "content-type": "application/json" },
      payload: { name: "   " },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe("origin_not_allowed");
  });
});

describe("Host allowlist", () => {
  it("refuses a request addressed to a hostname the install does not go by", async () => {
    const server = await serve();
    const response = await server.inject({ method: "GET", url: ROUTE, headers: { host: "evil.example" } });
    expect(response.statusCode).toBe(403);
    const withPort = await server.inject({ method: "GET", url: ROUTE, headers: { host: "evil.example:8080" } });
    expect(withPort.statusCode).toBe(403);
    const asset = await server.inject({
      method: "GET",
      url: "/assets/source/x.mp4",
      headers: { host: "evil.example" },
    });
    expect(asset.statusCode).toBe(403);
  });

  it("answers on the loopback names", async () => {
    const server = await serve();
    for (const host of ["localhost:8080", "localhost", "127.0.0.1:3000", "[::1]:3000", "LOCALHOST"]) {
      const response = await server.inject({ method: "GET", url: ROUTE, headers: { host } });
      expect(response.statusCode, host).toBe(400);
    }
  });

  it("answers on a hostname ALLOWED_HOSTS lists", async () => {
    const server = await serve({ ALLOWED_HOSTS: "veyso.example.com, other.example" });
    const listed = await server.inject({ method: "GET", url: ROUTE, headers: { host: "veyso.example.com" } });
    expect(listed.statusCode).toBe(400);
    const withPort = await server.inject({ method: "GET", url: ROUTE, headers: { host: "Veyso.Example.com:443" } });
    expect(withPort.statusCode).toBe(400);
    const other = await server.inject({ method: "GET", url: ROUTE, headers: { host: "evil.example" } });
    expect(other.statusCode).toBe(403);
  });

  // Liveness carries nothing, and a platform's probe addresses the machine by
  // whatever name or address it likes.
  it("leaves /health open to any Host", async () => {
    const server = await serve();
    const response = await server.inject({ method: "GET", url: "/health", headers: { host: "10.0.0.7:3000" } });
    expect(response.statusCode).toBe(200);
  });
});
