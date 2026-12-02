import type { FastifyInstance } from "fastify";
import { AppError } from "@veyso/core";

/**
 * What keeps other websites away from an install that has no login.
 *
 * The app reaches the API on its own origin (nginx in Docker, Vite's proxy in
 * development), so it needs no CORS at all. The only cross-origin caller is the
 * browser extension, plus whatever the self-hoster lists in CORS_ORIGIN.
 *
 * CORS alone is not enough, for two reasons:
 *
 * - A form post is a "simple" request. The browser sends it without asking and
 *   CORS only hides the answer, so a write from a foreign Origin is refused here.
 * - DNS rebinding: evil.example re-resolves to 127.0.0.1, and from then on the
 *   browser treats its calls as same-origin. They still arrive addressed to
 *   evil.example, so a request is only answered when its Host is a name this
 *   install goes by: loopback, or a hostname listed in ALLOWED_HOSTS.
 */

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]", "::1"];

/**
 * Every loopback name is this machine, so they compare as one host: `pnpm dev`
 * serves the app on 127.0.0.1:5173 and Vite's proxy hands the API localhost:3000.
 */
const sameHost = (a: string | null, b: string): boolean =>
  a === b || (a !== null && LOOPBACK.includes(a) && LOOPBACK.includes(b));

/** Liveness carries nothing, and a platform's probe may address the machine by its IP. */
const OPEN_PATHS = new Set(["/health"]);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const list = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

/** The hostname of a Host header: lower case, port dropped, IPv6 kept in brackets. */
export function hostnameOf(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  const colon = value.indexOf(":");
  // A bare IPv6 address has more than one colon and no port to drop.
  if (colon === -1 || value.indexOf(":", colon + 1) !== -1) return value;
  return value.slice(0, colon);
}

/** The origins granted CORS: the browser extension and whatever CORS_ORIGIN lists. */
export function crossOriginAllowed(): (origin: string) => boolean {
  const listed = new Set(list(process.env.CORS_ORIGIN));
  return (origin) => origin.startsWith("chrome-extension://") || listed.has(origin);
}

export function registerOriginGuard(app: FastifyInstance, allowed: (origin: string) => boolean): void {
  const allowedHosts = new Set([...LOOPBACK, ...list(process.env.ALLOWED_HOSTS).map(hostnameOf)]);

  app.addHook("onRequest", async (request) => {
    const path = request.url.split("?")[0] ?? "";
    if (OPEN_PATHS.has(path)) return;

    // The Host header, not request.hostname: trustProxy would let a client
    // choose the latter with X-Forwarded-Host.
    const host = hostnameOf(request.headers.host ?? "");
    if (!allowedHosts.has(host)) {
      throw new AppError(
        "This Veyso does not answer to that hostname. Add it to ALLOWED_HOSTS.",
        403,
        "host_not_allowed",
      );
    }

    const origin = request.headers.origin;
    if (!origin || SAFE_METHODS.has(request.method) || allowed(origin)) return;
    let originHost: string | null = null;
    try {
      originHost = hostnameOf(new URL(origin).host);
    } catch {
      // "null" (a sandboxed frame, a file) or garbage: not this install.
    }
    if (!sameHost(originHost, host)) {
      throw new AppError("Requests from other websites are not allowed", 403, "origin_not_allowed");
    }
  });
}
