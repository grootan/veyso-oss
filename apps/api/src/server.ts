import { stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { NotFoundError, ValidationError, assetKeySchema, limits } from "@veyso/core";
import { prisma, resolveProviderSettings } from "@veyso/database";
import { contentDisposition, createStorage } from "@veyso/media";
import { createProviders, describeProviders, unconfiguredProviders } from "@veyso/providers";
import { registerErrorHandler } from "./errors.js";
import { crossOriginAllowed, registerOriginGuard } from "./origin-guard.js";
import { registerVoiceRoutes } from "./routes/voices.js";
import { registerBrandRoutes } from "./routes/brand.js";
import { registerRecorderRoutes } from "./routes/recorder.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerLaunchVersionRoutes } from "./routes/launch-versions.js";
import { registerLanguageRoutes } from "./routes/languages.js";
import { registerKeepTermsRoutes } from "./routes/keep-terms.js";
import { registerSettingsRoutes } from "./routes/settings.js";
import { registerStepRoutes } from "./routes/steps.js";
import { registerPublicShareRoutes } from "./routes/public-shares.js";
import { registerShareRoutes } from "./routes/shares.js";
import { requestSerializer } from "./log-redact.js";

// For tests, which reach the API through this file.
export { setSiteLookup } from "./routes/brand.js";

const CONTENT_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export async function buildServer(): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      process.env.NODE_ENV === "test"
        ? false
        : // A signed link's signature never reaches the log; see log-redact.ts.
          { level: process.env.LOG_LEVEL ?? "info", serializers: { req: requestSerializer } },
    // JSON bodies stay small; uploads go through multipart, which has its own limit.
    bodyLimit: 8 * 1024 * 1024,
    trustProxy: true,
  });

  registerErrorHandler(app);

  // Before CORS, so a request to a foreign Host is refused before anything answers it.
  const allowed = crossOriginAllowed();
  registerOriginGuard(app, allowed);

  await app.register(cors, {
    // The app is same-origin and needs no grant; see origin-guard.ts.
    origin: (origin, callback) => callback(null, origin !== undefined && allowed(origin)),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  });

  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => {
    const raw = body as Buffer;

    // Empty bodies are handled the way Fastify handles them: a POST with no
    // body is not an empty object, it is a request that forgot something.
    if (raw.length === 0) {
      done(null, undefined);
      return;
    }

    try {
      done(null, JSON.parse(raw.toString("utf8")) as unknown);
    } catch (error) {
      const failure = error as Error & { statusCode?: number };
      failure.statusCode = 400;
      done(failure);
    }
  });

  await app.register(multipart, {
    limits: { fileSize: limits.maxUploadBytes, files: 1, fields: 8 },
  });

  const storage = createStorage();

  app.get("/health", async () => ({ status: "ok", version: process.env.npm_package_version ?? "0.1.0" }));

  /**
   * Readiness is distinct from liveness: the process can be up while Postgres is
   * still starting, and routing traffic to it then just produces 500s.
   */
  app.get("/ready", async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      // Reports the providers as configured now, including anything saved from
      // the settings page — a readiness probe that only knew about environment
      // variables would answer a question nobody asked.
      const settings = await resolveProviderSettings();
      const bundle = createProviders(settings);
      // `unconfigured` is reported rather than left to be inferred from the
      // names: a voice client built from a key with no narrator chosen is
      // named "elevenlabs" and still cannot speak, so the names alone stopped
      // being able to answer this.
      return {
        ready: true,
        providers: describeProviders(bundle),
        unconfigured: unconfiguredProviders(bundle, settings),
      };
    } catch {
      return reply.code(503).send({ ready: false, error: "database unavailable" });
    }
  });

  /**
   * Serves stored media. The key is validated and resolved by the storage
   * provider, which refuses anything that escapes the storage root, so a crafted
   * path cannot read arbitrary files.
   */
  app.get("/assets/*", async (request, reply) => {
    const raw = (request.params as Record<string, string>)["*"] ?? "";
    const parsed = assetKeySchema.safeParse(decodeURIComponent(raw));
    if (!parsed.success) throw new ValidationError("Invalid asset key");

    const key = parsed.data;
    if (!(await storage.exists(key))) throw new NotFoundError("Asset");

    /**
     * `?download` asks for the file rather than a preview of it.
     *
     * The name comes from the asset row rather than from the query, so a
     * crafted URL cannot choose what somebody's browser saves — and the row is
     * where the project's own name was written when the render finished.
     */
    const wantsDownload = "download" in (request.query as Record<string, unknown>);
    const downloadAs = wantsDownload
      ? ((await prisma.videoAsset.findUnique({ where: { key }, select: { filename: true } }))?.filename ??
        key.split("/").pop())
      : undefined;

    // Object storage answers with a signed URL, and the browser is sent
    // straight there. It matters more than a redirect usually does: seeking in
    // a 4K master is a stream of range requests, and serving those from here
    // would mean this process holding the whole file — which is the shared disk
    // the object store exists to remove. Local storage answers with our own
    // /assets/… path, which is where we already are, so it streams below.
    const url = await storage.getUrl(key, downloadAs);
    if (/^https?:\/\//.test(url)) return reply.redirect(url, 302);

    const path = await storage.resolvePath(key);
    const info = await stat(path);
    const extension = key.split(".").pop()?.toLowerCase() ?? "";
    const contentType = CONTENT_TYPES[extension] ?? "application/octet-stream";

    const range = request.headers.range;
    const match = range ? /bytes=(\d*)-(\d*)/.exec(range) : null;
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : info.size - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || end >= info.size) {
        return reply.code(416).header("content-range", `bytes */${info.size}`).send();
      }
      return reply
        .code(206)
        .header("content-type", contentType)
        .header("content-range", `bytes ${start}-${end}/${info.size}`)
        .header("accept-ranges", "bytes")
        .header("content-length", end - start + 1)
        .send(createReadStream(path, { start, end }));
    }

    // Same-origin here, so the header is ours to set. The bucket path cannot
    // use one — it is a redirect to somebody else's server — which is why the
    // disposition is signed into that URL instead.
    if (downloadAs) reply.header("content-disposition", contentDisposition(downloadAs));

    return reply
      .header("content-type", contentType)
      .header("content-length", info.size)
      .header("accept-ranges", "bytes")
      .header("cache-control", "private, max-age=3600")
      .send(createReadStream(path));
  });

  await registerPublicShareRoutes(app);

  await registerBrandRoutes(app);
  await registerVoiceRoutes(app);
  await registerRecorderRoutes(app);
  await registerProjectRoutes(app);
  await registerLaunchVersionRoutes(app);
  await registerLanguageRoutes(app);
  await registerKeepTermsRoutes(app);
  await registerShareRoutes(app);
  await registerSettingsRoutes(app);
  await registerStepRoutes(app);

  return app;
}
