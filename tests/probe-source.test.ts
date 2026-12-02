import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INVALID_MEDIA_MESSAGE, InvalidMediaError } from "@veyso/core";
import { probeSource } from "@veyso/media";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "probe-source-"));
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("probing an upload", () => {
  it("calls an empty file invalid, without asking ffprobe", async () => {
    const path = join(dir, "empty.webm");
    await writeFile(path, "");
    const error = await probeSource(path).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvalidMediaError);
    expect(error).toMatchObject({
      code: "invalid_media",
      statusCode: 422,
      message: INVALID_MEDIA_MESSAGE,
      details: { sizeBytes: 0 },
    });
  });
});

describe.skipIf(!hasFfmpeg)("probing an upload with ffprobe", () => {
  it("calls a file that is not a video invalid, and keeps what ffprobe said", async () => {
    const path = join(dir, "garbage.webm");
    await writeFile(path, Buffer.from("this is not a webm at all, just some text".repeat(50)));
    const error = await probeSource(path).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvalidMediaError);
    expect((error as InvalidMediaError).message).toBe(INVALID_MEDIA_MESSAGE);
    expect(JSON.stringify((error as InvalidMediaError).details)).toMatch(/Invalid data|EBML/);
  });

  it("calls a WebM cut off before its header invalid", async () => {
    const whole = join(dir, "whole.webm");
    spawnSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=160x120:rate=10:duration=1",
      "-c:v",
      "libvpx",
      whole,
    ]);
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(whole);
    const headless = join(dir, "headless.webm");
    await writeFile(headless, bytes.subarray(64));
    await expect(probeSource(headless)).rejects.toBeInstanceOf(InvalidMediaError);
  });

  it("reads a real recording", async () => {
    const path = join(dir, "real.webm");
    spawnSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=160x120:rate=10:duration=1",
      "-c:v",
      "libvpx",
      path,
    ]);
    const metadata = await probeSource(path);
    expect(metadata.hasVideo).toBe(true);
    expect(metadata.durationSeconds).toBeGreaterThan(0.5);
  });

  // What "Record here" uploads: a browser's MediaRecorder never goes back to
  // write the duration, so the container says nothing about length.
  it("reads a browser recording whose header carries no duration", async () => {
    const path = join(dir, "browser.webm");
    const source = "testsrc=size=160x120:rate=10:duration=2";
    spawnSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      source,
      "-c:v",
      "libvpx",
      "-live",
      "1",
      "-f",
      "webm",
      path,
    ]);
    const declared = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
    expect(declared.stdout.toString().trim()).toBe("N/A");
    const metadata = await probeSource(path);
    expect(metadata.durationSeconds).toBeGreaterThan(1.5);
  });
});
