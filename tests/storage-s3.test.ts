import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { S3StorageProvider } from "@veyso/media";

/**
 * The object-storage provider, against a real bucket.
 *
 * Mocking the S3 client here would test the mock. The things that actually go
 * wrong with object storage — a key that round-trips through a URL, a presigned
 * link a browser can follow, a multipart upload of something larger than one
 * part, a 404 that has three different names depending on the gateway — are all
 * properties of the endpoint, not of our code calling it.
 *
 * So this runs against whatever S3_TEST_ENDPOINT points at, and skips when
 * nothing does. MinIO is enough:
 *
 *   docker compose --profile s3 up -d minio
 *   S3_TEST_ENDPOINT=http://127.0.0.1:9000 \
 *   S3_TEST_ACCESS_KEY_ID=veyso S3_TEST_SECRET_ACCESS_KEY=veysosecret \
 *   npx vitest run tests/storage-s3.test.ts
 */
const endpoint = process.env.S3_TEST_ENDPOINT;
const describeS3 = endpoint ? describe : describe.skip;

describeS3("s3 storage", () => {
  let storage: S3StorageProvider;
  let work: string;
  const bucket = `veyso-test-${Date.now()}`;
  const written: string[] = [];

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), "veyso-s3-"));

    process.env.STORAGE_PROVIDER = "s3";
    process.env.S3_ENDPOINT = endpoint;
    process.env.S3_BUCKET = bucket;
    process.env.S3_REGION = "us-east-1";
    process.env.S3_ACCESS_KEY_ID = process.env.S3_TEST_ACCESS_KEY_ID;
    process.env.S3_SECRET_ACCESS_KEY = process.env.S3_TEST_SECRET_ACCESS_KEY;
    // MinIO cannot do virtual-host addressing on a bare IP.
    process.env.S3_FORCE_PATH_STYLE = "true";
    process.env.WORK_DIR = work;

    const { CreateBucketCommand, S3Client } = await import("@aws-sdk/client-s3");
    const client = new S3Client({
      endpoint,
      region: "us-east-1",
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.S3_TEST_ACCESS_KEY_ID!,
        secretAccessKey: process.env.S3_TEST_SECRET_ACCESS_KEY!,
      },
    });
    await client.send(new CreateBucketCommand({ Bucket: bucket }));

    const { S3StorageProvider } = await import("@veyso/media");
    storage = new S3StorageProvider();
  }, 60_000);

  afterAll(async () => {
    for (const key of written) await storage.delete(key).catch(() => undefined);
    await rm(work, { recursive: true, force: true });
  });

  it("round-trips bytes through a key", async () => {
    const asset = await storage.upload({
      filename: "notes.txt",
      source: new TextEncoder().encode("hello from the bucket"),
    });
    written.push(asset.key);

    expect(asset.sizeBytes).toBe(21);
    expect(asset.contentType).toBe("text/plain");
    expect(await storage.exists(asset.key)).toBe(true);

    const path = await storage.resolvePath(asset.key);
    expect(await readFile(path, "utf8")).toBe("hello from the bucket");
  });

  it("types what it stores, so a browser will play it", async () => {
    // A video stored as application/octet-stream is one Safari refuses to play.
    const source = join(work, "clip.mp4");
    await writeFile(source, Buffer.alloc(2048, 7));
    const asset = await storage.upload({ filename: "clip.mp4", source });
    written.push(asset.key);
    expect(asset.contentType).toBe("video/mp4");
  });

  it("reserves a path, and publishes only on commit", async () => {
    const reserved = await storage.reserve("render.mp4", "renders");
    expect(reserved.key.startsWith("renders/")).toBe(true);

    // Nothing is in the bucket yet — the caller has not written anything.
    expect(await storage.exists(reserved.key)).toBe(false);

    await mkdir(join(reserved.path, ".."), { recursive: true });
    await writeFile(reserved.path, Buffer.alloc(4096, 3));
    // Still nothing: writing the file is not publishing it.
    expect(await storage.exists(reserved.key)).toBe(false);

    const stored = await reserved.commit();
    written.push(stored.key);
    expect(stored.sizeBytes).toBe(4096);
    expect(await storage.exists(stored.key)).toBe(true);
  });

  it("refuses to commit a reservation nothing was written to", async () => {
    const reserved = await storage.reserve("missing.mp4", "renders");
    await expect(reserved.commit()).rejects.toThrow(/Nothing was written/);
  });

  it("carries a file bigger than one multipart chunk", async () => {
    // 6MB: over the 5MB minimum part size, so this is a genuine multipart
    // upload rather than a PutObject wearing the same interface.
    const source = join(work, "big.bin");
    await writeFile(source, Buffer.alloc(6 * 1024 * 1024, 1));
    const asset = await storage.upload({ filename: "big.bin", source });
    written.push(asset.key);

    expect(asset.sizeBytes).toBe(6 * 1024 * 1024);
    const path = await storage.resolvePath(asset.key);
    expect((await readFile(path)).byteLength).toBe(6 * 1024 * 1024);
  }, 60_000);

  it("hands out a signed URL that actually fetches", async () => {
    const asset = await storage.upload({
      filename: "signed.txt",
      source: new TextEncoder().encode("signed"),
    });
    written.push(asset.key);

    const url = await storage.getUrl(asset.key);
    expect(url).toMatch(/^https?:\/\//);
    // Signed, not public: the query carries the signature.
    expect(url).toContain("X-Amz-Signature");

    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("signed");
  });

  it("serves a range, which is what seeking a master actually does", async () => {
    const asset = await storage.upload({
      filename: "ranged.txt",
      source: new TextEncoder().encode("0123456789"),
    });
    written.push(asset.key);

    const response = await fetch(await storage.getUrl(asset.key), {
      headers: { range: "bytes=2-5" },
    });
    expect(response.status).toBe(206);
    expect(await response.text()).toBe("2345");
  });

  it("serves a cached file without asking the bucket at all", async () => {
    // The point of the cache is not that it saves a download — it is that it
    // saves a *round trip*. The renderer's asset server calls resolvePath on
    // every HTTP request headless Chrome makes, several per frame, and a
    // HeadObject in front of each one is what made a render that was quick on a
    // laptop crawl once it was deployed.
    //
    // Proven by deleting the object and resolving again: if anything still
    // asked the bucket, this would throw.
    const asset = await storage.upload({
      filename: "gone.txt",
      source: new TextEncoder().encode("still here"),
    });
    const path = await storage.resolvePath(asset.key);

    await storage.delete(asset.key);
    expect(await storage.exists(asset.key)).toBe(false);

    expect(await storage.resolvePath(asset.key)).toBe(path);
    expect(await readFile(path, "utf8")).toBe("still here");
  });

  it("caches a resolved file instead of fetching it again", async () => {
    const asset = await storage.upload({
      filename: "cached.txt",
      source: new TextEncoder().encode("cache me"),
    });
    written.push(asset.key);

    const first = await storage.resolvePath(asset.key);
    const second = await storage.resolvePath(asset.key);
    expect(second).toBe(first);
  });

  it("answers a missing key with a not-found, not a crash", async () => {
    const missing = "renders/00000000-0000-4000-8000-000000000000-nope.mp4";
    expect(await storage.exists(missing)).toBe(false);
    await expect(storage.resolvePath(missing)).rejects.toThrow();
  });

  it("refuses a key that tries to leave the bucket prefix", async () => {
    await expect(storage.exists("../../etc/passwd")).rejects.toThrow(/Invalid asset key/);
  });

  it("deletes", async () => {
    const asset = await storage.upload({
      filename: "temp.txt",
      source: new TextEncoder().encode("x"),
    });
    await storage.delete(asset.key);
    expect(await storage.exists(asset.key)).toBe(false);
  });
});
