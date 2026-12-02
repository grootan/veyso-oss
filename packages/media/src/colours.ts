import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runFfmpeg } from "./ffmpeg.js";

/**
 * How many frames are read, and how small each is scaled before reading.
 *
 * Eight by eight is not a thumbnail, it is a summary: ffmpeg's own area scaling
 * averages every source pixel into one of 64 cells, so a full frame arrives as
 * 64 honest averages for the price of 192 bytes. Twelve of those spread across
 * the recording is enough to tell an app's accent from a single coloured splash
 * on one slide, and cheap enough to do on every first build.
 */
const GRID = 8;
const FRAMES = 12;

/**
 * The colours a recording is made of, as `#rrggbb`.
 *
 * Written to a file as raw RGB rather than piped, and raw rather than PNG. The
 * ffmpeg helper decodes stdout as text, which mangles binary; and rawvideo needs
 * no image decoder at the other end, so this adds no dependency to read what it
 * writes. The bytes are exactly `GRID * GRID * 3` per frame, in order.
 *
 * Never throws. A backdrop chosen from the recording is a nicety, and a
 * recording that will not yield one must still produce a video — the caller
 * falls back to a plain background on an empty result.
 */
export async function sampleColours(videoPath: string, durationSeconds: number): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "veyso-colours-"));
  const out = join(dir, "frames.raw");

  try {
    // Spread across the whole recording rather than taken from the front: the
    // first seconds of a demo are often a loading state or a blank editor, and
    // a backdrop chosen from those describes nothing.
    const span = Math.max(1, durationSeconds);
    const fps = FRAMES / span;

    await runFfmpeg([
      "-v",
      "error",
      "-i",
      videoPath,
      "-vf",
      `fps=${fps.toFixed(6)},scale=${GRID}:${GRID}:flags=area`,
      "-frames:v",
      String(FRAMES),
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-y",
      out,
    ]);

    const bytes = await readFile(out);
    const colours: string[] = [];
    for (let i = 0; i + 2 < bytes.length; i += 3) {
      colours.push(
        `#${bytes[i].toString(16).padStart(2, "0")}${bytes[i + 1].toString(16).padStart(2, "0")}${bytes[i + 2].toString(16).padStart(2, "0")}`,
      );
    }
    return colours;
  } catch {
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
