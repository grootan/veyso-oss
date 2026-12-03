import { totalmem } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { bundle, type WebpackConfiguration } from "@remotion/bundler";
import { makeCancelSignal, renderMedia, renderStill, selectComposition, type CancelSignal } from "@remotion/renderer";
import { AppError, limits, outputSize, timelineDuration, validateTimeline, type Timeline } from "@veyso/core";
import { VEYSO_COMPOSITION_ID } from "@veyso/remotion";
export { startAssetServer, type AssetServer } from "./assets-server.js";

const require_ = createRequire(import.meta.url);

/**
 * Chromium's GL backend. The env var is validated rather than passed through so
 * a typo fails here instead of deep inside the browser launch.
 *
 * `swangle` rasterises in software, which is the only thing that works in a
 * container with no GPU — and is the wrong default on a developer's machine,
 * where it throws away the GPU entirely. macOS gets `angle`, which goes through
 * Metal.
 */
const OPEN_GL_RENDERERS = ["angle", "egl", "swiftshader", "swangle", "vulkan", "angle-egl"] as const;
type OpenGlRenderer = (typeof OPEN_GL_RENDERERS)[number];

export function openGlRenderer(): OpenGlRenderer {
  const configured = process.env.REMOTION_GL;
  if (OPEN_GL_RENDERERS.includes(configured as OpenGlRenderer)) return configured as OpenGlRenderer;
  return process.platform === "darwin" ? "angle" : "swangle";
}

/** Bundling is the slow part of a render; do it once per process. */
let bundlePromise: Promise<string> | null = null;

function entryPoint(): string {
  if (process.env.REMOTION_ENTRY) return process.env.REMOTION_ENTRY;
  // The package's `exports` points at src/index.ts; the Remotion entry that
  // calls registerRoot sits beside it.
  return join(dirname(require_.resolve("@veyso/remotion")), "entry.ts");
}

/**
 * The composition is written as TypeScript with NodeNext-style `./x.js`
 * specifiers, which Node and Vite resolve to the `.tsx` source but webpack does
 * not. `extensionAlias` teaches Remotion's bundler the same mapping, so one set
 * of sources serves the editor, the renderer and the studio.
 */
export const webpackOverride = (config: WebpackConfiguration): WebpackConfiguration => ({
  ...config,
  resolve: {
    ...config.resolve,
    extensionAlias: {
      ...config.resolve?.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
    },
  },
});

export async function getBundle(): Promise<string> {
  bundlePromise ??= bundle({ entryPoint: entryPoint(), webpackOverride });
  return bundlePromise;
}

export interface RenderOptions {
  timeline: Timeline;
  /** Absolute path of the file to write. */
  outputPath: string;
  /** Serves asset keys over HTTP for the headless browser. */
  assetBaseUrl: string;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
  /**
   * Stops the render partway.
   *
   * Remotion tears down its browser and rejects, rather than running to the end
   * and throwing the result away — which for a render measured in hours is the
   * difference between cancelling and waiting.
   */
  cancelSignal?: CancelSignal;
  codec?: "h264" | "h265";
  onProgress?: (progress: number) => void;
}

/**
 * Renders a timeline to a video file.
 *
 * Shared by the worker and the CLI so there is exactly one render path. No
 * provider is contacted: a valid timeline already references every asset it
 * needs, which is what makes two renders of the same timeline identical.
 */
export async function renderTimeline(options: RenderOptions): Promise<{ durationSeconds: number }> {
  const timeline = validateTimeline(options.timeline);
  const duration = timelineDuration(timeline);

  if (duration > limits.maxRenderDurationSeconds) {
    throw new AppError(
      `Video is ${Math.round(duration)}s, which exceeds the ${limits.maxRenderDurationSeconds}s render limit`,
      400,
      "too_long",
    );
  }

  const fps = options.fps ?? timeline.fps;
  const serveUrl = await getBundle();
  const inputProps = { timeline, assetBaseUrl: options.assetBaseUrl };

  const composition = await selectComposition({
    serveUrl,
    id: VEYSO_COMPOSITION_ID,
    inputProps,
    browserExecutable: process.env.REMOTION_BROWSER_EXECUTABLE,
  });

  /**
   * Output size, expressed as a scale rather than as different dimensions.
   *
   * The composition is authored in a fixed 1920-wide space — font sizes, corner
   * radii and shadow spreads in it are plain pixel values, and
   * `frameSchema.radius` says as much out loud. Mounting that tree in a
   * 3840-wide viewport would keep every one of those numbers at its 1080p size,
   * so a title that fills the frame at 1080p would take up half of it at 4K.
   *
   * Rendering the same composition at a higher device pixel ratio scales the
   * geometry along with the canvas, which is what makes a 4K export 4K rather
   * than 1080p layout on a larger sheet. It also fixes the 720p export, which
   * had the same fault in reverse: everything was drawn half again too big.
   *
   * A request for a different *shape* cannot be answered this way, so that one
   * still overrides the dimensions and accepts the reflow.
   */
  // The rule itself lives in core, because the browser renderer needs the same
  // one and a second copy of it is how a 4K export in a tab came out 1080p.
  const out = outputSize(timeline, { width: options.width, height: options.height });

  await renderMedia({
    composition: {
      ...composition,
      width: out.compositionWidth,
      height: out.compositionHeight,
      fps,
      durationInFrames: Math.max(1, Math.round(duration * fps)),
    },
    // Remotion rounds the scaled dimensions to even numbers itself, which h264
    // requires; there is nothing to round here.
    scale: out.scale,
    serveUrl,
    codec: options.codec ?? "h264",
    crf: options.crf ?? 18,
    outputLocation: options.outputPath,
    inputProps,
    browserExecutable: process.env.REMOTION_BROWSER_EXECUTABLE,
    // `null` lets Remotion pick from the core count. The previous default of 1
    // pinned every render to a single thread — an eighteen-core machine spent
    // thirteen minutes on a two-and-a-half-minute video because seventeen cores
    // sat idle. Only an explicit setting overrides it, for constrained hosts.
    // Blank lets Remotion size this from the core count. That is the right
    // default for speed and it is bounded by memory, not by cores: every
    // parallel tab holds full-resolution frame buffers, and they share the
    // machine with the frame cache below. `renderConcurrency` reads the env and
    // is where a constrained host says so.
    concurrency: renderConcurrency(),
    chromiumOptions: { gl: openGlRenderer() },
    // Remotion allows 30s per frame by default, which is generous on a machine
    // with a GPU and not generous at all on a shared vCPU rasterising in
    // software: a 4K frame with a blurred backdrop can take longer than that,
    // and the render fails at whatever frame first does — "Timeout (30000ms)
    // exceeded rendering the component at frame 313", two thirds of the way
    // through work already paid for. A slow frame is not a hung one, and the
    // job has its own timeout above this to catch a render that truly is.
    timeoutInMilliseconds: Number(process.env.RENDER_FRAME_TIMEOUT_MS ?? 120_000),
    // The frame cache, sized explicitly rather than left to Remotion's own
    // heuristic.
    //
    // Left null it takes what is going, and what is going depends on how many
    // tabs are already holding frame buffers — so on a busy machine it can be
    // squeezed until frames are evicted before they are used. That surfaces as
    // "No frame found at position N", which reads like a corrupt file and is
    // not: the frame is there, it was thrown away. This deployment hit it at a
    // position with a 0.017s gap either side, which is to say a perfectly
    // ordinary frame.
    //
    // A screen recording makes it likelier, because it is variable frame rate —
    // this one is nominally 60fps and actually 38.7, with gaps up to 1.6s — so
    // the extractor works harder and holds more to answer a given timestamp.
    offthreadVideoCacheSizeInBytes: frameCacheBytes(),
    cancelSignal: options.cancelSignal,
    onProgress: ({ progress }) => options.onProgress?.(progress),
  });

  return { durationSeconds: duration };
}

/**
 * One frame of a timeline, as a still.
 *
 * Used for the project's thumbnail. The list used to show a frame grabbed from
 * the recording during ingest, so every project was represented by whatever
 * happened to be on screen a second and a half in; this shows the card someone
 * actually designed.
 *
 * Frame 0 on purpose. It is the frame the card is built to be seen at, and now
 * that a card no longer fades up from nothing it is a finished picture.
 */
export async function renderTimelineStill(options: {
  timeline: unknown;
  assetBaseUrl: string;
  outputPath: string;
  frame?: number;
  width?: number;
}): Promise<void> {
  const timeline = validateTimeline(options.timeline);
  const serveUrl = await getBundle();
  const inputProps = { timeline, assetBaseUrl: options.assetBaseUrl };

  const composition = await selectComposition({
    serveUrl,
    id: VEYSO_COMPOSITION_ID,
    inputProps,
    browserExecutable: process.env.REMOTION_BROWSER_EXECUTABLE,
  });

  // A thumbnail is shown at a couple of hundred pixels; rendering it at the
  // composition's full width costs seconds and buys nothing.
  const scale = options.width ? options.width / timeline.width : 640 / timeline.width;

  await renderStill({
    composition: { ...composition, width: timeline.width, height: timeline.height },
    serveUrl,
    output: options.outputPath,
    frame: options.frame ?? 0,
    scale,
    inputProps,
    imageFormat: "jpeg",
    jpegQuality: 82,
    browserExecutable: process.env.REMOTION_BROWSER_EXECUTABLE,
    chromiumOptions: { gl: openGlRenderer() },
    overwrite: true,
  });
}

/** Validates a persisted timeline before it reaches Remotion. */
export function prepareRender(timeline: unknown): Timeline {
  return validateTimeline(timeline);
}

/**
 * A handle for stopping a render.
 *
 * Re-exported so the worker does not have to depend on @remotion/renderer just
 * to make one — this package is the only place Remotion is supposed to appear.
 */
export { makeCancelSignal, type CancelSignal };

/**
 * How many frames to render at once.
 *
 * Null means the core count, which is what Remotion is good at choosing. A
 * number is for a host where memory, not cores, is the binding constraint.
 */
function renderConcurrency(): number | null {
  const configured = process.env.RENDER_CONCURRENCY;
  return configured ? Number(configured) || null : null;
}

/**
 * The frame cache budget, in bytes.
 *
 * Defaults to a quarter of what the container reports, which is a guess made
 * deliberately rather than by omission: enough that ordinary frames are not
 * evicted between extraction and use, small enough to leave the parallel tabs
 * the room they need. Set RENDER_FRAME_CACHE_MB to override it on a host where
 * that balance is wrong.
 */
function frameCacheBytes(): number | null {
  const configured = process.env.RENDER_FRAME_CACHE_MB;
  if (configured) {
    const mb = Number(configured);
    return Number.isFinite(mb) && mb > 0 ? Math.round(mb * 1024 * 1024) : null;
  }
  // totalmem is the container's limit under cgroups v2, which is what Fly and
  // Docker both give us, so this is the machine's memory and not the host's.
  return Math.round(totalmem() / 4);
}
export {
  probeGeneratedPage,
  generatedFrameCount,
  renderGeneratedPage,
  renderLaunchBrief,
  type PageProbe,
  type LaunchRenderOptions,
} from "./generated.js";
