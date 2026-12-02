import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MAX_SPEEDUP, probeMedia, replaceAudio, speedFor, speedUpAudio } from "@veyso/media";

describe("speedFor", () => {
  it("leaves a clip that fits alone", () => {
    expect(speedFor(10, 10)).toEqual({ speed: 1, runsLong: false });
    expect(speedFor(5, 10)).toEqual({ speed: 1, runsLong: false });
  });

  it("speeds up a clip that is a little long", () => {
    const { speed, runsLong } = speedFor(11, 10);
    expect(speed).toBeCloseTo(1.1, 6);
    expect(runsLong).toBe(false);
  });

  it("caps the speedup and reports a clip that still runs long", () => {
    expect(speedFor(12, 10)).toEqual({ speed: MAX_SPEEDUP, runsLong: true });
    expect(speedFor(11.5, 10)).toEqual({ speed: MAX_SPEEDUP, runsLong: false });
  });

  it("treats no available time as running long", () => {
    expect(speedFor(3, 0)).toEqual({ speed: 1, runsLong: true });
    expect(speedFor(3, -1)).toEqual({ speed: 1, runsLong: true });
  });
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const dirs: string[] = [];
afterAll(async () => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

function make(args: string[]): void {
  const result = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);
  if (result.status !== 0) throw new Error(result.stderr.toString());
}

describe.skipIf(!hasFfmpeg)("ffmpeg language helpers", () => {
  async function workDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "veyso-lang-"));
    dirs.push(dir);
    return dir;
  }

  it("puts a new voice on a video, keeping the picture and the full length", async () => {
    const dir = await workDir();
    const video = join(dir, "video.mp4");
    const tone = join(dir, "tone.m4a");
    const out = join(dir, "out.mp4");
    make([
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=64x64:d=2",
      "-f",
      "lavfi",
      "-i",
      "anullsrc",
      "-t",
      "2",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      video,
    ]);
    make(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", tone]);

    await replaceAudio(video, tone, out);

    const before = await probeMedia(video);
    const after = await probeMedia(out);
    expect(after.videoCodec).toBe(before.videoCodec);
    expect(after.hasAudio).toBe(true);
    expect(after.durationSeconds).toBeGreaterThan(1.9);
    expect(after.durationSeconds).toBeLessThan(2.2);
  });

  it("works on a video that had no audio", async () => {
    const dir = await workDir();
    const video = join(dir, "silent.mp4");
    const tone = join(dir, "tone.m4a");
    const out = join(dir, "out.mp4");
    make(["-f", "lavfi", "-i", "color=c=black:s=64x64:d=2", "-c:v", "libx264", video]);
    make(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", tone]);

    await replaceAudio(video, tone, out);

    const after = await probeMedia(out);
    expect(after.hasAudio).toBe(true);
    expect(after.durationSeconds).toBeGreaterThan(1.9);
    expect(after.durationSeconds).toBeLessThan(2.2);
  });

  it("speeds a tone up so it is shorter", async () => {
    const dir = await workDir();
    const tone = join(dir, "tone.wav");
    const fast = join(dir, "fast.wav");
    make(["-f", "lavfi", "-i", "sine=frequency=440:duration=2.2", tone]);

    await speedUpAudio(tone, fast, 1.1);

    const { durationSeconds } = await probeMedia(fast);
    expect(durationSeconds).toBeGreaterThan(1.9);
    expect(durationSeconds).toBeLessThan(2.1);
  });

  it("copies the file when the speed is 1", async () => {
    const dir = await workDir();
    const tone = join(dir, "tone.wav");
    const same = join(dir, "same.wav");
    make(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", tone]);

    await speedUpAudio(tone, same, 1);

    const { durationSeconds } = await probeMedia(same);
    expect(durationSeconds).toBeCloseTo(1, 1);
  });
});
