import type { FastifyRequest } from "fastify";

/**
 * What the API writes to its log about a request, with secrets taken out.
 *
 * A signed languages zip link is good for minutes without a session, and its
 * signature is in the query string — which Fastify's default request log line
 * records whole. Anyone who can read the logs could otherwise replay a link
 * while it lasts. The parameter is kept, its value replaced, so a log line
 * still shows the link was signed.
 *
 * The same goes for a share's gate token (`?token=` on the public share): with
 * the slug, which is in the path, it is all a viewer needs to skip the email
 * gate, so it must not be readable from a log either.
 */

/** Query parameters whose value never reaches a log. */
const SECRET_PARAMS = ["signature", "token"];

/** The URL as it may be logged: every secret parameter's value replaced. */
export function redactedUrl(url: string): string {
  const at = url.indexOf("?");
  if (at === -1) return url;
  const query = url
    .slice(at + 1)
    .split("&")
    .map((pair) => {
      const name = decodeURIComponentSafe(pair.split("=")[0]);
      return SECRET_PARAMS.includes(name) ? `${pair.split("=")[0]}=REDACTED` : pair;
    })
    .join("&");
  return `${url.slice(0, at)}?${query}`;
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Fastify's default request serializer, with the URL redacted. */
export function requestSerializer(request: FastifyRequest) {
  return {
    method: request.method,
    url: redactedUrl(request.url),
    version: typeof request.headers?.["accept-version"] === "string" ? request.headers["accept-version"] : undefined,
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}
