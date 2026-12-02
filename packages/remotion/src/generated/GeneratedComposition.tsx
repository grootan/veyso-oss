import React, { useCallback, useEffect, useRef, useState } from "react";
import { AbsoluteFill, Audio, continueRender, delayRender, useCurrentFrame, useVideoConfig } from "remotion";
import {
  generatedPageShim,
  generatedVideoFps,
  screenTextLogPrefix,
  generatedVideoHeight,
  generatedVideoWidth,
} from "@veyso/core";

/**
 * A page a model wrote, sampled one frame at a time.
 *
 * Remotion does not play this page — it seeks to a frame, and whatever is on
 * screen when the screenshot is taken is the frame. So the loop here is: hold
 * the render back, tell the page which moment to draw, wait for it to say it
 * has, then let the screenshot happen. `delayRender` is what makes that a
 * guarantee rather than a hope.
 *
 * Doing it inside a composition rather than as a second capture pipeline is
 * the point. Frame parallelism, retries, progress, cancellation and encoding
 * all already exist and are already tested; a bespoke Playwright loop would be
 * a worse copy of each of them.
 */

export type GeneratedCompositionProps = {
  /** The complete page. Injected with the shim; never loaded from a URL. */
  html: string;
  /**
   * `@font-face` rules with the font files already inlined as data URIs.
   *
   * The iframe is opaque-origin, so it cannot fetch the bundled font files the
   * way the parent document does — and the container has no network, so it
   * cannot fetch them from anywhere else either. Faces must arrive as bytes or
   * the page silently draws in a system font, which is the kind of wrong that
   * looks deliberate.
   */
  fontFaceCss: string;
  /** How long the page runs. The model declares it; the schema caps it. */
  durationInSeconds: number;
  /**
   * The voice over the film, if there is one.
   *
   * A sibling of the page rather than anything inside it. The page runs in a
   * sandboxed iframe with no network and is sampled frame by frame; audio is
   * neither sampled nor drawable, and Remotion already knows how to lay a
   * track under a composition and mix it into the encode.
   */
  narrationUrl?: string;
  /**
   * Times to exercise instead of drawing a frame.
   *
   * When this is set the composition is not making a video — it is checking
   * that the page can survive being asked for every moment in it, and throwing
   * with the times that failed. One still renders the whole sweep.
   */
  probeTimes?: number[];
  /**
   * A language's words, as [English, translation, typed out] entries.
   *
   * The page draws in English and the shim swaps each text for its
   * translation after it is drawn; the page's code is never changed.
   */
  words?: [string, string, boolean][];
  /** During a sweep: report the words seen on screen, one log line each. */
  collectTexts?: boolean;
};

/**
 * The page, wrapped.
 *
 * The wrapper owns the frame protocol, the reset and the faces; the model owns
 * what is drawn. Keeping the boundary there means a generated page has exactly
 * one job to get right.
 */
function wrapPage(html: string, fontFaceCss: string): string {
  const head = `<style>
${fontFaceCss}
html, body { margin: 0; padding: 0; width: ${generatedVideoWidth}px; height: ${generatedVideoHeight}px; overflow: hidden; }
</style>`;
  const shim = `<script>${generatedPageShim}</script>`;
  // Appended rather than spliced into <head>, so a page without one still
  // works and a page with two heads is not made worse.
  return `${head}${html}${shim}`;
}

export const GeneratedComposition: React.FC<GeneratedCompositionProps> = ({
  html,
  fontFaceCss,
  probeTimes,
  narrationUrl,
  words,
  collectTexts,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const iframe = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);

  /**
   * A page error is thrown from the component, which fails the whole render.
   *
   * Deliberately loud. The alternative is a black video that encodes cleanly
   * and reaches somebody's dashboard, and the caller's fallback can only run
   * if the render actually reports that it failed.
   */
  const [failure, setFailure] = useState<string | null>(null);

  const [readyHandle] = useState(() => delayRender("generated page: load", { timeoutInMilliseconds: 30_000 }));

  const onReady = useCallback(() => {
    setReady(true);
    continueRender(readyHandle);
  }, [readyHandle]);

  // The page announces itself rather than relying on the iframe's load event,
  // because `load` fires when the document is parsed and the shim is what
  // actually has to be listening.
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow) return;
      if ((event.data as { veyso?: string } | null)?.veyso === "ready") onReady();
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [onReady]);

  /** The sweep. Runs once, instead of drawing, when probe times are given. */
  useEffect(() => {
    if (!ready || failure || !probeTimes?.length) return;
    const target = iframe.current?.contentWindow;
    if (!target) return;

    const handle = delayRender("generated page: sweep", { timeoutInMilliseconds: 120_000 });
    let settled = false;
    const listener = (event: MessageEvent) => {
      if (event.source !== target) return;
      const data = event.data as {
        veyso?: string;
        failures?: { time: number; message: string }[];
        texts?: { text: string; typed: boolean }[];
      } | null;
      if (data?.veyso !== "swept") return;
      window.removeEventListener("message", listener);
      // One line a text: the probe reads them from the browser's log.
      if (collectTexts) for (const text of data.texts ?? []) console.info(screenTextLogPrefix + JSON.stringify(text));
      if (data.failures?.length) {
        setFailure(data.failures.map((one) => `at ${one.time.toFixed(1)}s: ${one.message}`).join("; "));
      }
      if (!settled) {
        settled = true;
        continueRender(handle);
      }
    };
    window.addEventListener("message", listener);
    target.postMessage({ veyso: "sweep", times: probeTimes, words, collect: collectTexts }, "*");
    return () => {
      window.removeEventListener("message", listener);
      if (!settled) {
        settled = true;
        continueRender(handle);
      }
    };
  }, [ready, failure, probeTimes, words, collectTexts]);

  useEffect(() => {
    if (!ready || failure || probeTimes?.length) return;
    const target = iframe.current?.contentWindow;
    if (!target) return;

    const handle = delayRender(`generated page: frame ${frame}`, { timeoutInMilliseconds: 30_000 });
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      continueRender(handle);
    };

    const listener = (event: MessageEvent) => {
      if (event.source !== target) return;
      const data = event.data as { veyso?: string; frame?: number; failed?: string | null } | null;
      // The frame is carried back and checked. Without it a late reply from
      // the previous frame would release this one, and the screenshot would
      // catch the wrong moment — a fault that shows up as a video that is
      // subtly, consistently one frame behind.
      if (data?.veyso !== "drawn" || data.frame !== frame) return;
      if (data.failed) setFailure(data.failed);
      window.removeEventListener("message", listener);
      finish();
    };

    window.addEventListener("message", listener);
    target.postMessage({ veyso: "draw", frame, time: frame / fps, words }, "*");

    return () => {
      window.removeEventListener("message", listener);
      finish();
    };
  }, [frame, fps, ready, failure, probeTimes, words]);

  if (failure) throw new Error(`generated page failed to draw: ${failure}`);

  return (
    <AbsoluteFill style={{ background: "#000000" }}>
      {/*
        Not while sweeping. The probe renders one still to exercise every
        moment of the page, and fetching and decoding an audio file for a frame
        nobody keeps is pure cost.
      */}
      {narrationUrl && !probeTimes?.length ? <Audio src={narrationUrl} /> : null}
      <iframe
        ref={iframe}
        title="generated"
        // No `allow-same-origin`. The page runs at an opaque origin, so it
        // cannot reach the parent document, its storage or its cookies, and
        // cannot navigate the top frame. Scripts are all it gets.
        sandbox="allow-scripts"
        srcDoc={wrapPage(html, fontFaceCss)}
        width={generatedVideoWidth}
        height={generatedVideoHeight}
        style={{ border: "none", display: "block", width: "100%", height: "100%" }}
      />
    </AbsoluteFill>
  );
};

export const calculateGeneratedMetadata = ({ props }: { props: GeneratedCompositionProps }) => ({
  props,
  durationInFrames: Math.round(props.durationInSeconds * generatedVideoFps),
  fps: generatedVideoFps,
  width: generatedVideoWidth,
  height: generatedVideoHeight,
});
