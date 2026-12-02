import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { InvalidMediaError, ProviderError, filmstrip, filmstripGrid } from "@veyso/core";

/**
 * FFmpeg is always invoked with an argument array and never through a shell, so
 * filenames and user-supplied text cannot be interpreted as shell syntax.
 */
/**
 * Where to find a media tool: what was configured, or its name on PATH.
 *
 * The distinction this exists for is blank versus unset. `.env.example` ships
 * `FFMPEG_PATH=` and `FFPROBE_PATH=` blank, meaning "find them on PATH" — but
 * neither docker-compose's `env_file` nor a plain `.env` delivers a blank line
 * as unset. Both deliver an empty string, and `??` keeps an empty string. The
 * result was `spawn("")`, which surfaces as `The argument 'file' cannot be
 * empty` from inside node:child_process, with nothing in it to suggest ffmpeg.
 */
export function toolPath(configured: string | undefined, fallback: string): string {
  const trimmed = configured?.trim();
  return trimmed ? trimmed : fallback;
}

const FFMPEG = toolPath(process.env.FFMPEG_PATH, "ffmpeg");
const FFPROBE = toolPath(process.env.FFPROBE_PATH, "ffprobe");
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_STDERR_CHARS = 1_000_000;

function assertSafeArgs(args: string[]): void {
  for (const arg of args) {
    if (typeof arg !== "string") throw new ProviderError("ffmpeg arguments must be strings");
    if (arg.includes("\0")) throw new ProviderError("ffmpeg arguments must not contain null bytes");
  }
}

interface RunResult {
  stdout: string;
  stderr: string;
}

function run(bin: string, args: string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    // Validated inside the promise so a bad argument rejects like every other
    // failure, rather than throwing synchronously out of an async-looking call.
    try {
      assertSafeArgs(args);
    } catch (error) {
      reject(error);
      return;
    }

    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new ProviderError(`${bin} timed out after ${timeoutMs}ms`, true));
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    // ffmpeg is chatty, and filters like `showinfo` emit a line per frame, so
    // stderr is capped rather than dropped: callers parse it, errors read the tail.
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-MAX_STDERR_CHARS);
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new ProviderError(
          `${bin} could not be started. Install it, set FFMPEG_PATH, or run the Docker worker image. (${error.message})`,
        ),
      );
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      // The tail in details too, so a caller can tell a bad file from a broken tool.
      else
        reject(
          new ProviderError(`${bin} exited with code ${code}: ${stderr.slice(-500)}`, false, {
            exitCode: code,
            stderr: stderr.slice(-2000),
          }),
        );
    });
  });
}

export const runFfmpeg = (args: string[], timeoutMs?: number) => run(FFMPEG, args, timeoutMs);
export const runFfprobe = (args: string[], timeoutMs?: number) => run(FFPROBE, args, timeoutMs);

export interface MediaMetadata {
  durationSeconds: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  sizeBytes: number;
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  duration?: string;
}

/** Parses ffprobe's `num/den` frame-rate notation. */
function parseFrameRate(value: string | undefined): number | null {
  if (!value) return null;
  const [num, den] = value.split("/").map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  const fps = num / den;
  return Number.isFinite(fps) && fps > 0 ? Number(fps.toFixed(3)) : null;
}

/**
 * Measures duration by decoding the file.
 *
 * MediaRecorder writes WebM as a live stream and never seeks back to fill in the
 * duration, so a browser recording carries none in its container — ffprobe
 * reports N/A for the format and for every stream. Decoding is the only way to
 * find out. It costs a couple of seconds even for a long recording and only runs
 * when the container did not say, so the common case pays nothing.
 */
async function measureDurationByDecoding(filePath: string): Promise<number> {
  const { stderr } = await runFfmpeg(["-i", filePath, "-f", "null", "-"]);
  const progress = [...stderr.matchAll(/time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  const last = progress.at(-1);
  if (!last) return 0;
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
}

export async function probeMedia(filePath: string): Promise<MediaMetadata> {
  const { stdout } = await runFfprobe([
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    filePath,
  ]);

  let parsed: { streams?: ProbeStream[]; format?: { duration?: string; size?: string } };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    throw new ProviderError("ffprobe returned output that could not be parsed");
  }

  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");

  const declared = Number(parsed.format?.duration ?? video?.duration ?? audio?.duration ?? 0);
  let duration = Number.isFinite(declared) && declared > 0 ? declared : 0;

  // A browser recording arrives with no duration at all. Without this the file
  // looks empty and the pipeline rejects it as unplayable.
  if (duration === 0 && (video || audio)) {
    duration = await measureDurationByDecoding(filePath);
  }

  return {
    durationSeconds: duration,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps: parseFrameRate(video?.avg_frame_rate),
    hasAudio: Boolean(audio),
    hasVideo: Boolean(video),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    sizeBytes: Number(parsed.format?.size ?? 0),
  };
}

/** Extracts a mono 16 kHz MP3, which is what the transcription providers want. */
export async function extractAudio(inputPath: string, outputPath: string): Promise<void> {
  await runFfmpeg(["-y", "-i", inputPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", "-f", "mp3", outputPath]);
}

/**
 * A constant-frame-rate, downscaled copy of the recording for the editor.
 *
 * Screen recorders emit a frame only when the picture changes, so a two-minute
 * capture can hold gaps of two seconds between frames alongside stretches at
 * 60fps. A browser asked to seek around that lands on the wrong sample and
 * visibly jumps backwards, which reads as the video looping. Forcing a fixed
 * cadence gives every composition frame exactly one source frame to land on.
 *
 * It is also a great deal smaller: a 4K Retina capture will not decode in real
 * time in a preview pane, however well timed it is.
 */
export async function transcodeProxy(
  inputPath: string,
  outputPath: string,
  options: { fps?: number; maxWidth?: number; crf?: number } = {},
): Promise<void> {
  const fps = Math.min(60, Math.max(1, Math.round(options.fps ?? 30)));
  const maxWidth = Math.min(3840, Math.max(320, Math.round(options.maxWidth ?? 1280)));
  const crf = Math.min(40, Math.max(14, Math.round(options.crf ?? 23)));

  await runFfmpeg(
    [
      "-y",
      "-i",
      inputPath,
      // `fps` resamples rather than merely tagging: it duplicates and drops
      // frames as needed so the output really is constant rate.
      "-vf",
      `fps=${fps},scale='min(${maxWidth},iw)':-2:flags=bicubic`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      String(crf),
      "-pix_fmt",
      "yuv420p",
      // Seeking is the whole point, and a two-second keyframe interval keeps it cheap.
      "-g",
      String(fps * 2),
      "-an",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    // Long recordings transcode slowly; the default timeout is tuned for probes.
    30 * 60 * 1000,
  );
}

/**
 * The recording again as an MP4 that opens anywhere: H.264 and AAC, at its own
 * size and frame timing, with a real duration and the index at the front.
 *
 * A browser recorder's WebM has neither a duration nor a seek index, and
 * QuickTime cannot open WebM at all, so the file someone downloads back is one
 * their Mac will not play. Visually lossless rather than lossless: this is the
 * copy to watch and share, and the source stays as it arrived.
 */
export async function transcodeToMp4(inputPath: string, outputPath: string): Promise<void> {
  await runFfmpeg(
    [
      "-y",
      "-i",
      inputPath,
      // Even dimensions, which yuv420p needs; a recorded window can be odd.
      "-vf",
      "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    30 * 60 * 1000,
  );
}

export interface KeepRange {
  start: number;
  end: number;
}

/**
 * Writes a new recording containing only the kept ranges, joined end to end.
 *
 * Re-encodes rather than stream-copies: a stream copy can only cut on
 * keyframes, which on a screen recording can be seconds away from where the cut
 * belongs, and would leave the joins landing in the wrong places.
 */
export async function cutVideo(
  inputPath: string,
  outputPath: string,
  keeps: readonly KeepRange[],
  options: { hasAudio: boolean; fps: number },
): Promise<void> {
  if (keeps.length === 0) throw new ProviderError("Nothing was kept, so there is nothing to write", false);

  const filters: string[] = [];
  const labels: string[] = [];

  keeps.forEach((range, index) => {
    filters.push(
      `[0:v]trim=start=${range.start.toFixed(3)}:end=${range.end.toFixed(3)},setpts=PTS-STARTPTS[v${index}]`,
    );
    labels.push(`[v${index}]`);
    if (options.hasAudio) {
      filters.push(
        `[0:a]atrim=start=${range.start.toFixed(3)}:end=${range.end.toFixed(3)},asetpts=PTS-STARTPTS[a${index}]`,
      );
      labels.push(`[a${index}]`);
    }
  });

  const streams = options.hasAudio ? 2 : 1;
  const outputs = options.hasAudio ? "[v][a]" : "[v]";
  const graph = `${filters.join(";")};${labels.join("")}concat=n=${keeps.length}:v=1:a=${streams - 1}${outputs}`;

  await runFfmpeg(
    [
      "-y",
      "-i",
      inputPath,
      "-filter_complex",
      graph,
      "-map",
      "[v]",
      ...(options.hasAudio ? ["-map", "[a]"] : []),
      // A fixed rate here as well: the joins would otherwise inherit the
      // source's variable timing and land between frames.
      "-r",
      String(Math.round(options.fps)),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      ...(options.hasAudio ? ["-c:a", "aac", "-b:a", "192k"] : []),
      "-movflags",
      "+faststart",
      outputPath,
    ],
    45 * 60 * 1000,
  );
}

export interface MixTrack {
  /** Absolute path to the audio file. */
  path: string;
  /** Seconds from the start of the finished video. */
  startAt: number;
  duration: number;
  trimStart: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
}

/**
 * Flattens the timeline's audio layers into one file.
 *
 * Useful well beyond export: the editor preview runs the whole composition in a
 * browser and cannot always hold realtime, and when it slips it drags the audio
 * elements back into sync — which sounds exactly like stuttering narration even
 * though the underlying clips are fine. Mixing them offline is the only way to
 * hear what the render will actually contain.
 *
 * `normalize=0` on amix matters: the default divides by the number of inputs,
 * so a seven-line narration would come out roughly seven times too quiet.
 */
export async function mixAudioTracks(tracks: MixTrack[], outputPath: string, totalSeconds: number): Promise<void> {
  if (tracks.length === 0) throw new ProviderError("There is no audio to mix", false);

  const inputs: string[] = [];
  const filters: string[] = [];
  const labels: string[] = [];

  tracks.forEach((track, index) => {
    inputs.push("-i", track.path);

    const stages = [`atrim=start=${track.trimStart.toFixed(3)}`, "asetpts=PTS-STARTPTS"];
    if (track.fadeIn > 0) stages.push(`afade=t=in:st=0:d=${track.fadeIn.toFixed(3)}`);
    if (track.fadeOut > 0) {
      const from = Math.max(0, track.duration - track.fadeOut);
      stages.push(`afade=t=out:st=${from.toFixed(3)}:d=${track.fadeOut.toFixed(3)}`);
    }
    stages.push(`volume=${track.volume.toFixed(3)}`);

    // adelay wants one value per channel, and the sources are mono or stereo.
    const delay = Math.max(0, Math.round(track.startAt * 1000));
    stages.push(`adelay=${delay}|${delay}`);

    filters.push(`[${index}:a]${stages.join(",")}[a${index}]`);
    labels.push(`[a${index}]`);
  });

  const graph = `${filters.join(";")};${labels.join("")}amix=inputs=${tracks.length}:normalize=0:dropout_transition=0[out]`;

  await runFfmpeg(
    [
      "-y",
      ...inputs,
      "-filter_complex",
      graph,
      "-map",
      "[out]",
      "-t",
      totalSeconds.toFixed(3),
      "-ar",
      "44100",
      "-ac",
      "2",
      "-b:a",
      "160k",
      outputPath,
    ],
    10 * 60 * 1000,
  );
}

/** The most a voiced line is sped up to fit its slot; beyond this it sounds rushed. */
export const MAX_SPEEDUP = 1.15;

/**
 * How fast to play a clip so it fits the time available. Never slows down, and
 * stops at MAX_SPEEDUP — `runsLong` says the clip still overruns at that speed.
 */
export function speedFor(clipSeconds: number, availableSeconds: number): { speed: number; runsLong: boolean } {
  if (!(availableSeconds > 0)) return { speed: 1, runsLong: true };
  const ratio = clipSeconds / availableSeconds;
  return {
    speed: Math.min(MAX_SPEEDUP, Math.max(1, ratio)),
    runsLong: ratio > MAX_SPEEDUP + 1e-6,
  };
}

/** Plays audio faster without changing its pitch. atempo accepts 0.5 to 2.0. */
export async function speedUpAudio(input: string, output: string, speed: number): Promise<void> {
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    throw new ProviderError("Audio speed must be between 0.5 and 2", false);
  }
  if (speed === 1) {
    await copyFile(input, output);
    return;
  }
  await runFfmpeg(["-y", "-i", input, "-filter:a", `atempo=${speed.toFixed(4)}`, output]);
}

/**
 * Puts a new soundtrack on a video without re-encoding the picture.
 *
 * The result is exactly as long as the video: a shorter voice is padded with
 * silence and a longer one is cut, so the picture is never truncated.
 */
export async function replaceAudio(video: string, audio: string, output: string): Promise<void> {
  const { durationSeconds } = await probeMedia(video);
  await runFfmpeg([
    "-y",
    "-i",
    video,
    "-i",
    audio,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-af",
    "apad",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-t",
    durationSeconds.toFixed(3),
    "-movflags",
    "+faststart",
    output,
  ]);
}

/** EBU R128 loudness normalisation so AI voice and original audio sit at the same level. */
export async function normalizeAudio(inputPath: string, outputPath: string): Promise<void> {
  await runFfmpeg(["-y", "-i", inputPath, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "44100", outputPath]);
}

/**
 * The frame rate the content actually reaches, not the average.
 *
 * A screen recorder emits a frame only when the picture changes, so the average
 * rate of a two-minute demo is dragged down by every second spent reading a
 * static page — this recording averages 37fps while genuinely running at 58
 * during typing. Transcoding to the average silently drops every other frame
 * exactly where the detail is.
 *
 * The 95th percentile of per-second frame counts is used rather than the
 * maximum, so one anomalous second cannot double a project's render cost.
 */
export async function measurePeakFps(inputPath: string): Promise<number> {
  const { stdout } = await runFfprobe([
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "frame=pts_time",
    "-of",
    "csv=p=0",
    inputPath,
  ]);

  const perSecond = new Map<number, number>();
  for (const line of stdout.split("\n")) {
    const value = Number.parseFloat(line);
    if (!Number.isFinite(value)) continue;
    const bucket = Math.floor(value);
    perSecond.set(bucket, (perSecond.get(bucket) ?? 0) + 1);
  }
  if (perSecond.size === 0) return 0;

  const counts = [...perSecond.values()].sort((a, b) => a - b);
  return counts[Math.min(counts.length - 1, Math.floor(counts.length * 0.95))];
}

/**
 * A contact sheet of the whole recording, as one file.
 *
 * The script editor shows a frame beside every sync point, and those points
 * move as the user edits. Individual thumbnails would go stale the moment one
 * moved and would mean an asset each; a strip is one ffmpeg call and one
 * request, and any timestamp maps to a cell by arithmetic.
 */
export async function buildFilmstrip(
  inputPath: string,
  outputPath: string,
  durationSeconds: number,
): Promise<{ columns: number; rows: number; cells: number; interval: number }> {
  const { cells, columns, rows } = filmstripGrid(durationSeconds);
  const interval = filmstrip.intervalSeconds;

  await runFfmpeg(
    [
      "-y",
      "-i",
      inputPath,
      "-frames:v",
      "1",
      "-vf",
      // `-2` keeps the height even, which the encoders require, and the tile
      // filter needs every cell to be the same size.
      `fps=1/${interval},scale=${filmstrip.cellWidth}:-2,tile=${columns}x${rows}`,
      "-q:v",
      "6",
      outputPath,
    ],
    15 * 60 * 1000,
  );

  return { columns, rows, cells, interval };
}

export async function extractThumbnail(inputPath: string, outputPath: string, atSeconds = 1): Promise<void> {
  const seek = Math.max(0, Number.isFinite(atSeconds) ? atSeconds : 0).toFixed(3);
  await runFfmpeg([
    "-y",
    "-ss",
    seek,
    "-i",
    inputPath,
    "-frames:v",
    "1",
    "-vf",
    "scale=640:-2",
    "-q:v",
    "4",
    outputPath,
  ]);
}

/**
 * Timestamps where the picture changes sharply. Used as a cheap, dependency-free
 * signal for action detection when no interaction metadata is available.
 */
export async function detectSceneChanges(inputPath: string, threshold = 0.25): Promise<number[]> {
  const safeThreshold = Math.min(0.9, Math.max(0.05, threshold));
  // `showinfo` logs one line per surviving frame to stderr; that is the only
  // ffmpeg output that reliably carries presentation timestamps.
  const { stderr } = await runFfmpeg([
    "-i",
    inputPath,
    "-vf",
    `select='gt(scene,${safeThreshold})',showinfo`,
    "-an",
    "-f",
    "null",
    "-",
  ]);

  const timestamps: number[] = [];
  for (const match of stderr.matchAll(/pts_time:([0-9.]+)/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) timestamps.push(Number(value.toFixed(3)));
  }
  return [...new Set(timestamps)].sort((a, b) => a - b);
}

/**
 * A handful of frames that stand for the whole recording.
 *
 * Chosen at scene changes and spread out enough to be worth looking at
 * separately — a screen demo can change sharply five times in a second while a
 * menu animates, and paying a model to study five near-identical frames buys
 * nothing. Falls back to even spacing when the picture never changes much,
 * which is common for a recording of someone typing.
 *
 * Downscaled hard on the way out. A visual model needs to read the interface,
 * not count pixels, and a 4K frame costs several times a 1280px one for the
 * same answer.
 */
/**
 * Which moments to sample.
 *
 * Separated from the extraction so the choice can be asserted without spawning
 * ffmpeg — it is the part that decides what the analysis costs, and the part
 * most likely to be got wrong.
 */
export function pickKeyframeTimes(durationSeconds: number, sceneChanges: readonly number[], max: number): number[] {
  const duration = Math.max(0, durationSeconds);
  const cap = Math.max(1, Math.min(24, max));
  if (duration <= 0) return [];

  // At least this far apart, so the sample covers the recording rather than
  // clustering around one busy moment.
  const minGap = Math.max(1.5, duration / (cap * 2));
  const picked: number[] = [];
  for (const at of sceneChanges) {
    if (at < 0.2 || at > duration - 0.2) continue;
    if (picked.length > 0 && at - picked[picked.length - 1] < minGap) continue;
    picked.push(at);
    if (picked.length >= cap) break;
  }

  // Nothing changed enough to notice: sample evenly rather than returning
  // nothing, because "the picture is static" is itself worth describing.
  if (picked.length < 3) {
    const count = Math.min(cap, 6);
    return Array.from({ length: count }, (_, index) => Number((((index + 0.5) * duration) / count).toFixed(3)));
  }
  return picked;
}

export async function extractKeyframes(
  inputPath: string,
  outputDir: string,
  options: { durationSeconds: number; sceneChanges?: readonly number[]; max?: number; width?: number } = {
    durationSeconds: 0,
  },
): Promise<{ timestamp: number; imagePath: string }[]> {
  const max = Math.max(1, Math.min(24, options.max ?? 12));
  const width = options.width ?? 1280;
  const duration = Math.max(0, options.durationSeconds);
  if (duration <= 0) return [];

  const picked = pickKeyframeTimes(duration, options.sceneChanges ?? [], max);
  if (picked.length === 0) return [];

  await mkdir(outputDir, { recursive: true });

  const frames: { timestamp: number; imagePath: string }[] = [];
  for (const [index, timestamp] of picked.entries()) {
    const imagePath = join(outputDir, `keyframe-${String(index).padStart(3, "0")}.jpg`);
    // One seek per frame. Slower than a single filtered pass, but it lands on
    // the exact moment asked for, and a dozen seeks is nothing next to the
    // model call they feed.
    await runFfmpeg([
      "-ss",
      timestamp.toFixed(3),
      "-i",
      inputPath,
      "-frames:v",
      "1",
      "-vf",
      `scale=${width}:-2`,
      "-q:v",
      "4",
      "-y",
      imagePath,
    ]);
    frames.push({ timestamp, imagePath });
  }
  return frames;
}

/**
 * One frame a second, scaled down, for judging a recording second by second.
 *
 * A single filtered pass rather than a seek per frame: `extractKeyframes` seeks
 * because it wants a dozen exact moments, and three hundred seeks into a long
 * recording would take longer than the model calls they feed. Frame `i` is the
 * picture at second `i`.
 */
export async function extractFramesPerSecond(inputPath: string, outputDir: string, width = 768): Promise<string[]> {
  await mkdir(outputDir, { recursive: true });
  await runFfmpeg(
    ["-y", "-i", inputPath, "-vf", `fps=1,scale=${width}:-2`, "-q:v", "5", join(outputDir, "%05d.jpg")],
    30 * 60 * 1000,
  );
  return (await readdir(outputDir))
    .filter((name) => name.endsWith(".jpg"))
    .sort()
    .map((name) => join(outputDir, name));
}

/** What ffprobe says about a file that holds nothing it can read. */
const UNREADABLE =
  /Invalid data found when processing input|EBML header parsing failed|moov atom not found|could not find codec parameters|End of file/i;

/**
 * Probes a file the customer uploaded, and says so plainly when it is unusable.
 *
 * `probeMedia` reports ffprobe's own words, which are right for a file we made
 * and meaningless to somebody whose recording came through empty. An empty
 * file, one ffprobe cannot parse, and one with no length at all are each an
 * `InvalidMediaError`; anything else (ffprobe missing, a timeout) is still the
 * tool's failure and passes through unchanged.
 */
export async function probeSource(filePath: string): Promise<MediaMetadata> {
  const sizeBytes = (await stat(filePath)).size;
  if (sizeBytes === 0) throw new InvalidMediaError(undefined, { sizeBytes });

  let metadata: MediaMetadata;
  try {
    metadata = await probeMedia(filePath);
  } catch (error) {
    const details = error instanceof ProviderError ? (error.details as { stderr?: unknown } | undefined) : undefined;
    const stderr = typeof details?.stderr === "string" ? details.stderr : "";
    if (stderr && UNREADABLE.test(stderr)) throw new InvalidMediaError(undefined, { sizeBytes, stderr });
    throw error;
  }

  if (!(metadata.durationSeconds > 0)) {
    throw new InvalidMediaError(undefined, { sizeBytes, hasVideo: metadata.hasVideo, hasAudio: metadata.hasAudio });
  }
  return metadata;
}
