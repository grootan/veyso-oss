import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCancelSignal, renderMedia, renderStill, selectComposition, type CancelSignal } from "@remotion/renderer";
import {
  generatedVideoFps,
  readScreenWords,
  screenTextLogPrefix,
  type LaunchBrief,
  type LaunchSectionKey,
  type ScreenWord,
} from "@veyso/core";
import { getBundle, openGlRenderer } from "./index.js";

/**
 * Ask a generated page for every moment in the film before rendering any of it.
 *
 * Validation is static: it reads the page and can say a rule is broken, but it
 * cannot say the page throws at 37.4 seconds because an array ran out. That
 * only shows up when something asks for that moment — and asking for the first
 * time during the real render means finding out after hundreds of frames have
 * been encoded, on a job somebody is waiting on.
 *
 * So the page is swept first. The sweep happens inside the page, in a single
 * load, which is why this costs seconds rather than a browser launch per
 * sample. What comes back is the times that failed and what they said, which
 * is exactly what a retry needs to be a correction rather than a re-roll.
 */
export interface PageProbe {
  ok: boolean;
  /** Empty when ok. Otherwise the failing times and their messages. */
  failure: string | null;
  sampled: number;
  /**
   * The words a viewer sees, as the sweep found them on screen: whole texts,
   * in the order they first appear, numbers as {1}, {2}…. Empty unless asked.
   */
  texts: ScreenWord[];
}

export async function probeGeneratedPage({
  html,
  fontFaceCss,
  durationInSeconds,
  samplesPerSecond = 4,
  collectTexts = false,
  words,
}: {
  html: string;
  fontFaceCss: string;
  durationInSeconds: number;
  /**
   * Four a second, by default.
   *
   * Dense enough to catch a fault that lasts a fraction of a second, cheap
   * enough that the whole sweep is one page load. Sampling every frame would
   * be exact and would also be the render.
   */
  samplesPerSecond?: number;
  /** Also read the words on screen. */
  collectTexts?: boolean;
  /** Sweep a language's film: its words swapped in as it draws. */
  words?: [string, string, boolean][];
}): Promise<PageProbe> {
  const count = Math.max(2, Math.round(durationInSeconds * samplesPerSecond));
  const times = Array.from({ length: count }, (_, index) => (index * durationInSeconds) / (count - 1));

  const inputProps = { html, fontFaceCss, durationInSeconds, probeTimes: times, collectTexts, words };
  const texts: ScreenWord[] = [];
  const serveUrl = await getBundle();
  const composition = await selectComposition({ serveUrl, id: "GENERATED", inputProps });

  const directory = mkdtempSync(join(tmpdir(), "veyso-probe-"));
  try {
    await renderStill({
      composition,
      serveUrl,
      output: join(directory, "probe.png"),
      // The image is discarded; the sweep runs on mount, before any frame.
      frame: 0,
      inputProps,
      onBrowserLog: (log) => {
        if (!log.text.startsWith(screenTextLogPrefix)) return;
        try {
          texts.push(...(readScreenWords([JSON.parse(log.text.slice(screenTextLogPrefix.length))]) ?? []));
        } catch {
          // A line that did not arrive whole is one text fewer, never a failed film.
        }
      },
    });
    return { ok: true, failure: null, sampled: times.length, texts };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const drawn = /generated page failed to draw: (.*)/s.exec(message);
    return { ok: false, failure: drawn ? drawn[1] : message, sampled: times.length, texts: [] };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The frame count a generated page of this length occupies. */
export const generatedFrameCount = (seconds: number): number => Math.round(seconds * generatedVideoFps);

export interface LaunchRenderOptions {
  outputPath: string;
  /**
   * A URL the headless browser can fetch the voice from.
   *
   * Served by the local asset server, like every other file a render needs —
   * a path on disk is no use to a browser.
   */
  narrationUrl?: string;
  onProgress?: (progress: number) => void;
  cancelSignal?: CancelSignal;
}

/**
 * A model-written page, encoded.
 *
 * The same composition the probe uses, without the probe times — so what is
 * rendered is exactly what was swept, rather than a second code path that
 * could differ from the one that was checked.
 */
export async function renderGeneratedPage(
  options: LaunchRenderOptions & {
    html: string;
    fontFaceCss: string;
    durationInSeconds: number;
    /** A language's words, swapped in as each frame is drawn. */
    words?: [string, string, boolean][];
  },
): Promise<{ durationSeconds: number }> {
  const inputProps = {
    html: options.html,
    fontFaceCss: options.fontFaceCss,
    durationInSeconds: options.durationInSeconds,
    narrationUrl: options.narrationUrl,
    words: options.words,
  };
  const serveUrl = await getBundle();
  const composition = await selectComposition({ serveUrl, id: "GENERATED", inputProps });

  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    outputLocation: options.outputPath,
    inputProps,
    chromiumOptions: { gl: openGlRenderer() },
    cancelSignal: options.cancelSignal,
    onProgress: ({ progress }) => options.onProgress?.(progress),
  });

  return { durationSeconds: composition.durationInFrames / composition.fps };
}

/**
 * The fallback film, from a brief rather than a page.
 *
 * Hand-built compositions, so this cannot fail for any reason the generated
 * path can: there is no model-written code to throw, no page to truncate and
 * nothing to validate. It is the floor under the feature — a signup that ends
 * without a video is the one outcome worth engineering against.
 */
export async function renderLaunchBrief(
  options: LaunchRenderOptions & {
    brief: LaunchBrief;
    sections?: { key: LaunchSectionKey; from: number; durationInFrames: number }[];
  },
): Promise<{ durationSeconds: number }> {
  const inputProps = { brief: options.brief, narrationUrl: options.narrationUrl, sections: options.sections };
  const serveUrl = await getBundle();
  const composition = await selectComposition({ serveUrl, id: "LAUNCH", inputProps });

  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    outputLocation: options.outputPath,
    inputProps,
    chromiumOptions: { gl: openGlRenderer() },
    cancelSignal: options.cancelSignal,
    onProgress: ({ progress }) => options.onProgress?.(progress),
  });

  return { durationSeconds: composition.durationInFrames / composition.fps };
}

export { makeCancelSignal };
