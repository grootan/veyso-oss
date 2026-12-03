import type { Timeline } from "./timeline.js";

/**
 * How to render a timeline at a size other than its own.
 *
 * The composition is authored in a fixed 1920-wide space: font sizes, corner
 * radii and shadow offsets in it are plain pixel values. Mounting that tree in
 * a 3840-wide viewport keeps every one of those numbers at its 1080p size, so
 * a title that fills the frame at 1080p takes up half of it at 4K. The answer
 * is not different dimensions but a higher device pixel ratio, which scales
 * the geometry along with the canvas.
 *
 * A request for a different *shape* cannot be answered that way, so that one
 * does change the dimensions and accepts the reflow.
 *
 * This lives in core because both renderers need it and they had already
 * drifted: the server did this correctly and the browser passed the timeline's
 * own size through, so a 4K export made in a tab came out 1080p. One
 * definition is the only thing that keeps them agreeing.
 */
export interface OutputSize {
  /** Mount the composition at this size. */
  compositionWidth: number;
  compositionHeight: number;
  /** Render it at this device pixel ratio. */
  scale: number;
  /** What actually comes out, which is what to quote and to record. */
  width: number;
  height: number;
}

export function outputSize(timeline: Timeline, target?: { width?: number; height?: number }): OutputSize {
  const width = target?.width ?? timeline.width;
  const height = target?.height ?? timeline.height;

  const scale = width / timeline.width;
  // Within a pixel, because a 16:9 target need not divide exactly.
  const sameShape = Math.abs(height - timeline.height * scale) < 1;

  if (!sameShape) {
    return { compositionWidth: width, compositionHeight: height, scale: 1, width, height };
  }

  return {
    compositionWidth: timeline.width,
    compositionHeight: timeline.height,
    scale,
    width,
    height,
  };
}
