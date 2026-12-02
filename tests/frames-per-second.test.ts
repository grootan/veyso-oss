import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { extractFramesPerSecond } from "@veyso/media";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const dirs: string[] = [];
afterAll(async () => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

describe.skipIf(!hasFfmpeg)("extractFramesPerSecond", () => {
  it("takes one frame a second, in order, at the asked width", async () => {
    const dir = await mkdtemp(join(tmpdir(), "veyso-fps-"));
    dirs.push(dir);
    const clip = join(dir, "clip.mp4");
    spawnSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=1280x720:rate=30:duration=4",
      clip,
    ]);

    const frames = await extractFramesPerSecond(clip, join(dir, "frames"), 320);

    expect(frames).toHaveLength(4);
    expect(frames).toEqual([...frames].sort());
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0", frames[0]]);
    expect(probe.stdout.toString().trim()).toBe("320");
  });
});
