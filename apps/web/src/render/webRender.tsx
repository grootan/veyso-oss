import React from "react";
import { Audio, Video } from "@remotion/media";
import { canRenderMediaOnWeb, renderMediaOnWeb } from "@remotion/web-renderer";
import {
  AssetUrlsContext,
  MediaComponentsProvider,
  VeysoComposition,
  VEYSO_COMPOSITION_ID,
  type VeysoCompositionProps,
  RenderingProvider,
} from "@veyso/remotion";
import type { OutputSize, Timeline, TimelineLayout } from "@veyso/core";
import { webRenderUnsupportedFeatures } from "./unsupported.js";

/**
 * Rendering the same composition in the browser, to find out whether it is
 * faster than doing it on a server with no GPU.
 *
 * This is a measurement, not a feature. It exists because the two approaches
 * are hard to compare by reasoning: the worker has four cores and rasterises
 * every frame in software, because Fly has no GPU and `REMOTION_GL` is set to
 * `swangle`. A laptop has one thread available here and a hardware video
 * encoder. Which wins is a question about somebody's actual machine, and the
 * only way to answer it is to run both and look.
 *
 * Two things in the composition are not supported by the web renderer, and
 * both are known going in:
 *
 * `<OffthreadVideo>` and Remotion's own `<Audio>` are both unsupported —
 * `<Video>` and `<Audio>` from `@remotion/media` are passed in below instead. That is not a free swap on a real recording. The
 * whole reason the worker uses OffthreadVideo is that a screen capture is
 * variable frame rate, and this deployment's own source is "nominally 60fps
 * and actually 38.7, with gaps up to 1.6s". Whether `<Video>` lands on the
 * same frames is part of what this measures.
 *
 * `backdrop-filter` is unsupported, which is the blur in `Focus.tsx`. A
 * timeline with blur regions will render without them. That is a wrong video,
 * not a slow one, so the caller says so rather than pretending.
 */
export interface WebRenderProgress {
  progress: number;
  encodedFrames: number;
  estimatedMsRemaining: number | null;
}

export interface WebRenderResult {
  blob: Blob;
  elapsedMs: number;
  framesRendered: number;
  /** Frames per second achieved, for comparing against the server's number. */
  fps: number;
}

/** Whether this browser can do it at all. Chrome 94+, Firefox 130+, Safari 26+. */
export function webRenderSupported(): boolean {
  return typeof window !== "undefined" && "VideoEncoder" in window && "VideoDecoder" in window;
}

/**
 * Whether this browser's own encoder will accept these dimensions.
 *
 * The dimensions alone, with no timeline involved — asked to decide what to
 * *offer* rather than what to do with something already chosen. 4K is the
 * reason it exists: a worker will encode 3840x2160 on any machine, but in a
 * tab it depends on the hardware encoder in front of it, and the answer varies
 * between two laptops of the same age.
 *
 * Remotion is asked rather than guessed at. The honest version of this check
 * is a `VideoEncoder.isConfigSupported` call with the right H.264 level in the
 * codec string, and getting that string wrong fails in the direction that
 * offers an option which cannot work.
 *
 * `false` on anything unexpected, including no WebCodecs at all. The caller is
 * deciding whether to show a bigger, slower option, and not offering one that
 * might have worked is a smaller mistake than offering one that cannot.
 */
export async function canEncodeSize(width: number, height: number): Promise<boolean> {
  if (!webRenderSupported()) return false;
  try {
    const verdict = await canRenderMediaOnWeb({ container: "mp4", width, height });
    return verdict.canRender;
  } catch {
    return false;
  }
}

export interface BrowserRenderVerdict {
  /** Whether to render here rather than on a worker. */
  possible: boolean;
  /** Why not, in words somebody can act on. Empty when it is possible. */
  reasons: string[];
}

/**
 * Whether this browser can render this timeline, asked before either is tried.
 *
 * Two questions that fail differently, so both are asked. Remotion answers the
 * first — can this browser encode these dimensions in this codec — and it
 * answers it properly, by probing WebCodecs rather than sniffing a user agent.
 * Anything it calls an error stops us; anything it calls a warning does not,
 * because a warning there means the output differs rather than does not exist.
 *
 * The second is ours: does this timeline use something the browser renderer
 * draws wrong. That one matters more, because it fails silently. A codec it
 * cannot encode throws; a blur it cannot draw simply is not there.
 */
export async function canRenderHere(
  timeline: Timeline,
  /**
   * The pixels that will actually come out, which is not the composition size
   * whenever a preset asks for something other than the timeline's own — the
   * encoder has to be asked about the output, or a 4K export is cleared by a
   * probe of 1080p.
   */
  output: { width: number; height: number },
): Promise<BrowserRenderVerdict> {
  if (!webRenderSupported()) {
    return { possible: false, reasons: ["this browser has no WebCodecs"] };
  }

  const reasons = webRenderUnsupportedFeatures(timeline);

  try {
    const verdict = await canRenderMediaOnWeb({
      container: "mp4",
      width: output.width,
      height: output.height,
    });
    for (const issue of verdict.issues) {
      if (issue.severity === "error") reasons.push(issue.message);
    }
    if (!verdict.canRender && reasons.length === 0) {
      reasons.push("this browser cannot encode that video");
    }
  } catch (cause) {
    // A check that will not run is not a licence to proceed.
    reasons.push((cause as Error).message);
  }

  return { possible: reasons.length === 0, reasons };
}

export async function renderInBrowser(input: {
  timeline: Timeline;
  layout: TimelineLayout;
  /**
   * The size to export at, from `outputSize()`.
   *
   * Not folded into `layout`, because it is two numbers and a scale rather
   * than one pair: the composition is authored in a 1920-wide space and its
   * font sizes and radii are plain pixels, so a bigger export is the same
   * composition at a higher device pixel ratio, not a wider viewport.
   *
   * Omitted renders at the timeline's own size, which is what the sample
   * render wants.
   */
  output?: OutputSize;
  assetBaseUrl?: string;
  /**
   * Keys resolved to URLs the browser may fetch directly.
   *
   * Required in practice on object storage. Without it every media fetch goes
   * through `/assets/<key>`, which redirects to the bucket — and a preflighted
   * request, which any `Range` fetch is, may not follow a cross-origin
   * redirect. The browser reports it as a CORS failure against a bucket whose
   * CORS is fine.
   */
  assetUrls?: Record<string, string>;
  /**
   * Render only the first N frames.
   *
   * For a measurement this is most of the value: a per-frame rate is the
   * answer, and waiting out a whole video to get it means finding any failure
   * at the end rather than the start.
   */
  maxFrames?: number;
  signal?: AbortSignal;
  onProgress?: (progress: WebRenderProgress) => void;
}): Promise<WebRenderResult> {
  const { timeline, layout } = input;
  const startedAt = performance.now();

  /**
   * The composition, wrapped so its video layers use `<Video>`.
   *
   * Wrapped here rather than changed in the composition, because the worker
   * and the editor preview both want the default — this is the one caller that
   * does not.
   */
  const assetUrls = input.assetUrls ?? null;

  const Component: React.FC<VeysoCompositionProps> = (props) => (
    <AssetUrlsContext.Provider value={assetUrls}>
      {/* Says out loud that this is an encode, not a preview.
          Remotion's own `getRemotionEnvironment().isRendering` is false here —
          the composition renders outside the environment context that
          `@remotion/web-renderer` sets up — so the font gate never held the
          render, nothing forced the card's faces to download, and whether a
          frame got the right typeface came down to whether the browser had
          happened to finish fetching it. */}
      <RenderingProvider>
        <MediaComponentsProvider components={{ Video, Audio }}>
          <VeysoComposition {...props} />
        </MediaComponentsProvider>
      </RenderingProvider>
    </AssetUrlsContext.Provider>
  );

  const props: VeysoCompositionProps = { timeline, assetBaseUrl: input.assetBaseUrl ?? "/assets" };

  const output = input.output ?? {
    compositionWidth: layout.width,
    compositionHeight: layout.height,
    scale: 1,
    width: layout.width,
    height: layout.height,
  };

  const { getBlob } = await renderMediaOnWeb({
    composition: {
      id: VEYSO_COMPOSITION_ID,
      component: Component,
      durationInFrames: layout.totalFrames,
      fps: layout.fps,
      width: output.compositionWidth,
      height: output.compositionHeight,
      // Required whenever the props type has a mandatory field, and `timeline`
      // is one. The same object as `inputProps`: there is no meaningful default
      // timeline, and a composition rendered without one is not a video.
      defaultProps: props,
    },
    inputProps: props,
    container: "mp4",

    // The same mechanism the worker uses, for the same reason: it scales the
    // composition's pixel-valued geometry along with the canvas, so a 4K
    // export is 4K rather than a 1080p layout on a larger sheet.
    scale: output.scale,

    /**
     * The thing the whole experiment is about.
     *
     * The server rasterises every frame in software, because Fly has no GPU
     * and REMOTION_GL is swangle. Asking for hardware here is what makes the
     * comparison the one worth making — left at its default of
     * "no-preference" the browser may well pick software too, and the
     * measurement would be of the wrong thing.
     */
    hardwareAcceleration: "prefer-hardware",

    /**
     * 28 seconds is not enough to start.
     *
     * "Extracting audio for frame 0 was called but not cleared after 28000ms"
     * — the source here is a 156MB QuickTime being read over the network, and
     * nothing can draw frame 0 until its audio has been extracted. That is one
     * slow beginning, not a hang, which is exactly the distinction the worker
     * already makes: RENDER_FRAME_TIMEOUT_MS is 120s there for the same reason
     * and the same wording is in that comment.
     */
    delayRenderTimeoutInMilliseconds: 120_000,

    ...(input.maxFrames ? { frameRange: [0, input.maxFrames - 1] as [number, number] } : {}),
    signal: input.signal,
    onProgress: ({ progress, encodedFrames, renderEstimatedTime }) =>
      input.onProgress?.({
        progress,
        encodedFrames,
        estimatedMsRemaining: renderEstimatedTime ?? null,
      }),
  });

  const blob = await getBlob();
  const elapsedMs = performance.now() - startedAt;
  // What was rendered, not what the timeline holds — a sample run would
  // otherwise report a frame rate several times better than it achieved.
  const framesRendered = Math.min(input.maxFrames ?? layout.totalFrames, layout.totalFrames);

  return {
    blob,
    elapsedMs,
    framesRendered,
    fps: framesRendered / (elapsedMs / 1000),
  };
}

export { webRenderUnsupportedFeatures };
