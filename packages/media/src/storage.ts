import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { access, copyFile, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { pipeline as streamPipeline } from "node:stream/promises";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  AppError,
  NotFoundError,
  ValidationError,
  assetKeySchema,
  type ReservedAsset,
  type StorageProvider,
  type StoredAsset,
  type UploadInput,
} from "@veyso/core";

const DEFAULT_CONTENT_TYPE = "application/octet-stream";

/**
 * Enough of a mime table to make a browser play what we store.
 *
 * Object storage serves what it was told at upload time, and a video stored as
 * application/octet-stream is a video Safari refuses to play and Chrome offers
 * to download. Local storage never needed this because the API types the
 * response itself on the way out.
 */
const CONTENT_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  aac: "audio/aac",
  ogg: "audio/ogg",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  json: "application/json",
  txt: "text/plain",
};

export function contentTypeFor(filename: string): string {
  const ext = extname(filename).slice(1).toLowerCase();
  return CONTENT_TYPES[ext] ?? DEFAULT_CONTENT_TYPE;
}

/**
 * Resolves a configured path against the workspace root rather than the current
 * working directory.
 *
 * This matters more than it looks. `pnpm dev` starts each app from its own
 * package folder, so a cwd-relative `./storage` gives the API
 * `apps/api/storage` and the worker `apps/worker/storage` — two different
 * directories. Uploads land in one and the worker searches the other, and every
 * job fails with "Asset not found". Anchoring to the workspace root means the
 * same setting points at the same place no matter which package launched.
 *
 * Absolute paths (what the container images use) are taken as given.
 */
export function resolveConfiguredPath(configured: string): string {
  if (isAbsolute(configured)) return configured;

  let directory = process.cwd();
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(directory, "pnpm-workspace.yaml"))) return resolve(directory, configured);
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  // No workspace marker above us — a published package or an odd container
  // layout. The current directory is the only sensible anchor left.
  return resolve(configured);
}

/**
 * Reduces an uploaded filename to a short, printable stem. The original name is
 * kept only as a human-readable hint; uniqueness comes from a UUID prefix.
 */
export function sanitiseFilename(filename: string): string {
  const base = basename(filename).replace(/\\/g, "/").split("/").pop() ?? "file";
  const ext = extname(base)
    .slice(0, 12)
    .replace(/[^A-Za-z0-9.]/g, "");
  const stem = base
    .slice(0, base.length - extname(base).length)
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(0, 60);
  const safeStem = stem.length > 0 ? stem : "file";
  return ext.length > 1 ? `${safeStem}${ext}` : safeStem;
}

export function buildAssetKey(filename: string, prefix?: string): string {
  const safeName = sanitiseFilename(filename);
  const safePrefix = prefix ? prefix.replace(/[^A-Za-z0-9-]/g, "").slice(0, 40) : "";
  const key = safePrefix ? `${safePrefix}/${randomUUID()}-${safeName}` : `${randomUUID()}-${safeName}`;
  return assetKeySchema.parse(key);
}

export class LocalStorageProvider implements StorageProvider {
  readonly name = "local";
  private readonly root: string;

  constructor(root = process.env.LOCAL_STORAGE_PATH ?? "./storage") {
    this.root = resolveConfiguredPath(root);
  }

  /**
   * Validates the key's shape and then verifies the resolved path is genuinely
   * inside the storage root. Both checks matter: the schema rejects the obvious
   * traversal attempts, the containment check catches anything that slips past
   * it (symlinked roots, unicode oddities, future schema changes).
   */
  private pathFor(key: string): string {
    const parsed = assetKeySchema.safeParse(key);
    if (!parsed.success) throw new ValidationError("Invalid asset key", parsed.error.flatten());
    const candidate = resolve(this.root, parsed.data);
    if (candidate !== this.root && !candidate.startsWith(this.root + sep)) {
      throw new ValidationError("Asset key resolves outside the storage root");
    }
    return candidate;
  }

  async upload(input: UploadInput): Promise<StoredAsset> {
    const key = buildAssetKey(input.filename, input.prefix);
    const destination = this.pathFor(key);
    await mkdir(dirname(destination), { recursive: true });

    if (typeof input.source === "string") {
      await copyFile(input.source, destination);
    } else {
      await writeFile(destination, input.source);
    }

    const info = await stat(destination);
    return { key, sizeBytes: info.size, contentType: input.contentType ?? DEFAULT_CONTENT_TYPE };
  }

  async download(key: string): Promise<NodeJS.ReadableStream> {
    const path = this.pathFor(key);
    if (!(await this.exists(key))) throw new NotFoundError("Asset");
    return createReadStream(path);
  }

  async resolvePath(key: string): Promise<string> {
    const path = this.pathFor(key);
    if (!(await this.exists(key))) throw new NotFoundError("Asset");
    return path;
  }

  async exists(key: string): Promise<boolean> {
    try {
      await access(this.pathFor(key));
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  async getUrl(key: string, downloadAs?: string): Promise<string> {
    // Internal filesystem paths are never exposed; assets are served through
    // the API. The download name travels as a query parameter, because this
    // URL is same-origin and the route sets the header itself.
    const path = `/assets/${assetKeySchema.parse(key).split("/").map(encodeURIComponent).join("/")}`;
    return downloadAs ? `${path}?download=${encodeURIComponent(downloadAs)}` : path;
  }

  /**
   * Somewhere to write an asset that does not exist yet — an ffmpeg output
   * target, a Remotion render.
   *
   * Here the reserved path is already inside the storage root, so `commit` has
   * nothing to move and only measures what was written. It still has to be
   * called: the caller cannot tell which provider it is talking to, and on
   * object storage `commit` is the entire upload.
   */
  async reserve(filename: string, prefix?: string): Promise<ReservedAsset> {
    const key = buildAssetKey(filename, prefix);
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    return {
      key,
      path,
      commit: async () => {
        const info = await stat(path).catch(() => {
          throw new AppError(`Nothing was written to the reserved path for ${key}`, 500, "storage_error");
        });
        return { key, sizeBytes: info.size, contentType: contentTypeFor(filename) };
      },
    };
  }

  get rootPath(): string {
    return this.root;
  }
}

/**
 * S3-compatible object storage.
 *
 * Endpoint-agnostic on purpose: the same settings reach Tigris (which is what
 * `fly storage create` provisions), Cloudflare R2, MinIO in a test compose, or
 * AWS itself. Only `S3_BUCKET` is required — a missing endpoint means AWS, and
 * a missing region means the endpoint has an opinion of its own.
 *
 * The one awkward part of the contract is `resolvePath`. ffmpeg and Remotion
 * want a file, and a bucket is not one, so the bytes are fetched into a cache
 * under WORK_DIR and the path to that is returned. It is the expensive call;
 * `getUrl` exists so that serving media never has to make it.
 */
export class S3StorageProvider implements StorageProvider {
  readonly name = "s3";

  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly urlTtlSeconds: number;
  private readonly cacheRoot: string;
  private readonly cacheTtlMs: number;
  /** One fetch per key even when several jobs ask at once. */
  private readonly inflight = new Map<string, Promise<string>>();

  constructor() {
    // BUCKET_NAME and AWS_ENDPOINT_URL_S3 are what `fly storage create` writes
    // into an app when it provisions a Tigris bucket. Reading them means that
    // command is the whole setup, with nothing to copy across by hand — and the
    // explicit S3_* names still win for every other provider.
    const bucket = (process.env.S3_BUCKET || process.env.BUCKET_NAME)?.trim();
    if (!bucket) {
      throw new AppError(
        "STORAGE_PROVIDER=s3 requires S3_BUCKET (or BUCKET_NAME). See .env.example.",
        500,
        "config_error",
      );
    }
    this.bucket = bucket;
    this.urlTtlSeconds = Number(process.env.S3_URL_TTL_SECONDS ?? 3600);
    this.cacheTtlMs = Number(process.env.S3_CACHE_TTL_HOURS ?? 6) * 3600_000;
    this.cacheRoot = join(resolveConfiguredPath(process.env.WORK_DIR ?? "./work"), ".objects");

    const endpoint = (process.env.S3_ENDPOINT || process.env.AWS_ENDPOINT_URL_S3)?.trim();
    const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();

    this.client = new S3Client({
      region: (process.env.S3_REGION || process.env.AWS_REGION)?.trim() || "auto",
      ...(endpoint ? { endpoint } : {}),
      // MinIO and some self-hosted gateways cannot do virtual-host addressing,
      // where the bucket is a subdomain. Tigris, R2 and AWS all can.
      forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? "").toLowerCase() === "true",
      // Left unset, the SDK falls back to its own credential chain — the
      // AWS_ACCESS_KEY_ID pair that `fly storage create` sets, an instance
      // role, or ~/.aws. That is why these are not required here.
      ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
    });
  }

  private validKey(key: string): string {
    const parsed = assetKeySchema.safeParse(key);
    if (!parsed.success) throw new ValidationError("Invalid asset key", parsed.error.flatten());
    return parsed.data;
  }

  async upload(input: UploadInput): Promise<StoredAsset> {
    const key = buildAssetKey(input.filename, input.prefix);
    const contentType = input.contentType ?? contentTypeFor(input.filename);
    const body = typeof input.source === "string" ? createReadStream(input.source) : input.source;

    // lib-storage rather than PutObject: a 4K master is gigabytes, and this
    // splits it into parts and retries them individually instead of restarting a
    // two-gigabyte upload because one chunk timed out.
    await new Upload({
      client: this.client,
      params: { Bucket: this.bucket, Key: key, Body: body, ContentType: contentType },
    }).done();

    const sizeBytes = typeof input.source === "string" ? (await stat(input.source)).size : input.source.byteLength;
    return { key, sizeBytes, contentType };
  }

  async download(key: string): Promise<NodeJS.ReadableStream> {
    const valid = this.validKey(key);
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: valid }));
      if (!result.Body) throw new NotFoundError("Asset");
      return result.Body as NodeJS.ReadableStream;
    } catch (cause) {
      if (isMissing(cause)) throw new NotFoundError("Asset");
      throw cause;
    }
  }

  /**
   * The bytes, as a file on this machine.
   *
   * Cached by key, because a single render asks for the same master several
   * times — probe, proxy, filmstrip, composition — and re-downloading it each
   * time would be most of the job. The cache lives in WORK_DIR, which is
   * scratch: losing it costs a download, never an asset.
   */
  async resolvePath(key: string): Promise<string> {
    const valid = this.validKey(key);

    // The cached file first, and nothing else if it is there.
    //
    // This is the hot path, not a shortcut on one: the renderer's asset server
    // calls resolvePath on *every HTTP request* headless Chrome makes, which
    // for a render is several per frame. Asking the bucket whether the file is
    // still there each time put a network round trip in front of every one of
    // them — and because they all shared the in-flight promise below, they
    // queued behind each other to do it. On a laptop the same call is a
    // filesystem access and costs nothing, which is exactly why a render that
    // was quick locally crawled once it was deployed.
    //
    // Safe because a key is immutable: `buildAssetKey` puts a fresh UUID in
    // every one, and nothing ever writes twice to the same key. A cached file
    // for a key cannot be the wrong bytes — it can only be bytes for something
    // nobody will ask about again.
    const cached = await this.cachedPath(valid);
    if (cached) return cached;

    const existing = this.inflight.get(valid);
    if (existing) return existing;

    const fetching = this.fetchToCache(valid).finally(() => this.inflight.delete(valid));
    this.inflight.set(valid, fetching);
    return fetching;
  }

  /** Where a key's bytes live on this machine, if they have been fetched. */
  private async cachedPath(key: string): Promise<string | null> {
    const path = this.cacheFileFor(key);
    const info = await stat(path).catch(() => null);
    // Non-empty, because a zero-byte file is a download that did not finish —
    // a `.part` that somehow got renamed, or a disk that filled up.
    return info && info.size > 0 ? path : null;
  }

  /**
   * Hashed, because a key contains slashes and one flat directory is what we
   * want to prune, and suffixed with the real extension because ffmpeg and
   * Remotion both read it to decide what they are looking at.
   */
  private cacheFileFor(key: string): string {
    return join(this.cacheRoot, createHash("sha256").update(key).digest("hex").slice(0, 32) + extname(key));
  }

  private async fetchToCache(key: string): Promise<string> {
    const path = this.cacheFileFor(key);

    // Only now, with nothing cached, is it worth asking the bucket — and the
    // answer is needed, because a missing key has to be a NotFoundError rather
    // than a download that quietly produces an empty file.
    const head = await this.head(key);
    if (!head) throw new NotFoundError("Asset");

    const cached = await stat(path).catch(() => null);
    if (cached && cached.size === head.size) return path;

    await mkdir(this.cacheRoot, { recursive: true });
    // Written beside the target and moved into place, so a half-finished
    // download is never mistaken for a complete one by the size check above.
    const partial = `${path}.${randomUUID()}.part`;
    const body = await this.download(key);
    await streamPipeline(body, createWriteStream(partial));
    await rename(partial, path);

    void this.prune();
    return path;
  }

  /**
   * Keeps the cache from growing for ever.
   *
   * Nothing tells us when an asset stops being interesting, so age is the only
   * signal there is: anything untouched for S3_CACHE_TTL_HOURS goes. Failures
   * are swallowed on purpose — a full cache directory is a problem, and a job
   * that failed because tidying it did is a worse one.
   */
  private async prune(): Promise<void> {
    try {
      const cutoff = Date.now() - this.cacheTtlMs;
      for (const entry of await readdir(this.cacheRoot)) {
        const path = join(this.cacheRoot, entry);
        const info = await stat(path).catch(() => null);
        if (info && info.mtimeMs < cutoff) await rm(path, { force: true });
      }
    } catch {
      // Nothing here is worth failing a job over.
    }
  }

  async reserve(filename: string, prefix?: string): Promise<ReservedAsset> {
    const key = buildAssetKey(filename, prefix);
    const staging = join(resolveConfiguredPath(process.env.WORK_DIR ?? "./work"), ".staged", randomUUID());
    await mkdir(staging, { recursive: true });
    const path = join(staging, sanitiseFilename(filename));

    return {
      key,
      path,
      commit: async () => {
        const info = await stat(path).catch(() => {
          throw new AppError(`Nothing was written to the reserved path for ${key}`, 500, "storage_error");
        });
        const contentType = contentTypeFor(filename);
        await new Upload({
          client: this.client,
          params: { Bucket: this.bucket, Key: key, Body: createReadStream(path), ContentType: contentType },
        }).done();
        // The staged copy stays until the job's scratch is cleared: the caller
        // often probes what it has just written, and fetching a file back from
        // the bucket to measure one already on this disk would be absurd.
        return { key, sizeBytes: info.size, contentType };
      },
    };
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(this.validKey(key))) !== null;
  }

  private async head(key: string): Promise<{ size: number } | null> {
    try {
      const result = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: result.ContentLength ?? 0 };
    } catch (cause) {
      if (isMissing(cause)) return null;
      throw cause;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.validKey(key) }));
  }

  /**
   * A presigned URL the browser fetches straight from the bucket.
   *
   * This is the point of the whole provider. Seeking in a 4K master means range
   * requests, and answering those through the API would mean the API holding the
   * file — which is exactly the shared disk we are trying to be rid of. Signed
   * and short-lived, so an asset key is not a public URL.
   */
  /**
   * A signed URL, optionally one the browser will save rather than play.
   *
   * `downloadAs` is not a nicety. An `<a download>` is *silently ignored* when
   * the href is another origin — which a presigned bucket URL always is — so
   * clicking Download navigated to Tigris, which served the file as video/mp4
   * with no disposition, and Chrome played it. The only thing that can say
   * "save this" across origins is the response itself, and the only way to
   * influence a bucket's response is to sign the override into the URL.
   *
   * S3's `response-content-disposition` override does exactly that, and Tigris
   * implements it because it implements S3.
   */
  async getUrl(key: string, downloadAs?: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.validKey(key),
        ...(downloadAs ? { ResponseContentDisposition: contentDisposition(downloadAs) } : {}),
      }),
      { expiresIn: this.urlTtlSeconds },
    );
  }
}

/**
 * A Content-Disposition value that cannot break out of its own header.
 *
 * The quoted form carries the name for every browser, and the RFC 5987 form
 * beside it carries anything that is not ASCII. Both are escaped: a quote or a
 * newline in a project name would otherwise end the header early, which is
 * response-splitting rather than merely an odd filename.
 */
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** A 404 from the bucket, however this particular gateway spells it. */
function isMissing(cause: unknown): boolean {
  const error = cause as { name?: string; $metadata?: { httpStatusCode?: number } };
  return error?.name === "NotFound" || error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404;
}

let cached: StorageProvider | undefined;

export function createStorage(): StorageProvider {
  const kind = (process.env.STORAGE_PROVIDER ?? "local").toLowerCase();
  if (kind !== "local" && kind !== "s3") {
    throw new AppError(`Unknown STORAGE_PROVIDER '${kind}'`, 500, "config_error");
  }
  cached ??= kind === "s3" ? new S3StorageProvider() : new LocalStorageProvider();
  return cached;
}

/** Temp directory used for intermediates that never become durable assets. */
export async function tempDir(): Promise<string> {
  const dir = join(resolveConfiguredPath(process.env.WORK_DIR ?? "./work"), randomUUID());
  await mkdir(dir, { recursive: true });
  return dir;
}
