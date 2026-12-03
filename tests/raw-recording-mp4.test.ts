import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { probeMedia, transcodeToMp4 } from "@veyso/media";
import { needsOpenableCopy } from "../apps/worker/src/pipeline.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const dirs: string[] = [];
afterAll(async () => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

/**
 * The extension records WebM, which a Mac cannot open; "Download raw
 * recording" saves an MP4 of it instead.
 */
describe("which recordings get an MP4 to download", () => {
  it("is the ones a Mac cannot open", () => {
    expect(needsOpenableCopy("recording-1788855030043.webm")).toBe(true);
    expect(needsOpenableCopy("demo.MKV")).toBe(true);
    expect(needsOpenableCopy("demo.avi")).toBe(true);
    expect(needsOpenableCopy("recording")).toBe(true);
  });

  it("is not the ones that open as they are", () => {
    expect(needsOpenableCopy("Screen-Recording-2026-08-20.mov")).toBe(false);
    expect(needsOpenableCopy("input.mp4")).toBe(false);
    expect(needsOpenableCopy("clip.M4V")).toBe(false);
  });
});

describe.skipIf(!hasFfmpeg)("transcodeToMp4", () => {
  it("turns a recorder's WebM into an H.264 MP4 with a duration, at its own size", async () => {
    const dir = await mkdtemp(join(tmpdir(), "veyso-raw-"));
    dirs.push(dir);
    const webm = join(dir, "recording.webm");
    // An odd width, as a recorded window can be; yuv420p needs it made even.
    spawnSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=641x360:rate=30:duration=2",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=2",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      "-c:a",
      "libopus",
      webm,
    ]);

    const mp4 = join(dir, "out.mp4");
    await transcodeToMp4(webm, mp4);

    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", mp4]);
    expect(probe.stdout.toString().trim().split("\n").sort()).toEqual(["aac", "h264"]);
    const media = await probeMedia(mp4);
    expect(media.width).toBe(640);
    expect(media.height).toBe(360);
    expect(media.durationSeconds).toBeGreaterThan(1.9);
  });
});
