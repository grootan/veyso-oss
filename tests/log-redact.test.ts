import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SETTINGS_SECRET = "log-redact-test-secret";
});

const { redactedUrl, requestSerializer } = await import("../apps/api/src/log-redact.js");
const { signZipLink } = await import("../apps/api/src/download-link.js");
const { default: Fastify } = await import("../apps/api/node_modules/fastify/fastify.js");

const project = "11111111-1111-4111-8111-111111111111";

describe("what the API logs about a request", () => {
  it("replaces a signed link's signature, keeping the rest of the URL", () => {
    const { url } = signZipLink(project, "22222222-2222-4222-8222-222222222222");
    const signature = new URL(url, "http://x").searchParams.get("signature")!;
    const logged = redactedUrl(url);
    expect(logged).not.toContain(signature);
    expect(logged).toMatch(/[?&]signature=REDACTED(&|$)/);
    expect(logged).toContain(`/api/projects/${project}/languages/signed.zip?`);
    expect(logged).toContain("version=22222222-2222-4222-8222-222222222222");
    expect(logged).toMatch(/expires=\d+/);
  });

  it("replaces a share's gate token, keeping the slug and other parameters", () => {
    const logged = redactedUrl("/api/public/shares/Abc123Def4?token=lead-id.sig_value&x=1");
    expect(logged).toBe("/api/public/shares/Abc123Def4?token=REDACTED&x=1");
    expect(logged).not.toContain("sig_value");
  });

  it("leaves a URL with no secret alone", () => {
    expect(redactedUrl("/api/projects?x=1&y=2")).toBe("/api/projects?x=1&y=2");
    expect(redactedUrl("/health")).toBe("/health");
  });

  it("never writes the signature into a real request's log line", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const app = Fastify({ logger: { level: "info", stream, serializers: { req: requestSerializer } } });
    app.get("/api/projects/:id/languages/signed.zip", async () => ({ ok: true }));
    const { url } = signZipLink(project, undefined);
    const signature = new URL(url, "http://x").searchParams.get("signature")!;
    await app.inject({ method: "GET", url });
    await app.close();
    const log = lines.join("");
    expect(log).toContain("signature=REDACTED");
    expect(log).not.toContain(signature);
  });
});
