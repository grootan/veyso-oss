import { describe, expect, it } from "vitest";
import {
  backgroundPatterns,
  type Background,
  type BackgroundPattern,
  type FocusEffect,
  type Timeline,
} from "@veyso/core";
import { buildTimeline } from "@veyso/timeline";
import { webRenderUnsupportedFeatures } from "../apps/web/src/render/unsupported.js";

/**
 * Whether an export can happen in the customer's own tab.
 *
 * Export tries the browser first and falls back to a worker, and the
 * difference is money: a server render is charged and a browser one is not. So
 * every entry on this list costs somebody a free export every time they use
 * the feature, which is why each one was fixed rather than left refused.
 *
 * The list is empty now. Three things were on it — blurred regions, the
 * dimming around a highlight, and every background that was not a flat colour
 * or a linear gradient — and all three failed *silently*: the effect did not
 * appear, the export finished, and the file was quietly wrong.
 *
 * These assert that each is accepted, which is a weaker statement than it
 * looks. What they really guard is the rewrite: if somebody puts
 * `backdrop-filter` or a spread shadow back into the composition, this goes
 * green and the exports go quietly wrong again. The drawing tests in
 * `blur-region` and `dim-clip-path` are what catch that.
 */
const body = { assetKey: "source/a.mp4", duration: 20 };

function timelineWithFocus(modes: FocusEffect["mode"][]): Timeline {
  const { timeline } = buildTimeline({
    body,
    actions: modes.map((_, index) => ({
      id: `a${index}`,
      timestamp: index + 1,
      type: "click" as const,
      source: "metadata" as const,
      target: { x: 0.3, y: 0.4, width: 0.2, height: 0.1 },
    })),
  });

  timeline.sections.body.focus.forEach((effect, index) => {
    effect.mode = modes[index];
  });
  return timeline;
}

const pattern = (p: BackgroundPattern): Background => ({
  kind: "pattern",
  pattern: p,
  from: "#3b6ef6",
  to: "#0b1020",
});

describe("what the browser can render", () => {
  it("accepts a timeline with nothing on it", () => {
    const { timeline } = buildTimeline({ body });
    expect(webRenderUnsupportedFeatures(timeline)).toEqual([]);
  });

  it("accepts every focus mode there is", () => {
    // Zoom and cursor were always drawable. Blur and the two that dim —
    // highlight and callout — were not, and are now.
    for (const mode of ["zoom", "cursor", "blur", "highlight", "callout"] as const) {
      expect(webRenderUnsupportedFeatures(timelineWithFocus([mode]))).toEqual([]);
    }
  });

  it("accepts several at once", () => {
    expect(webRenderUnsupportedFeatures(timelineWithFocus(["blur", "highlight", "callout"]))).toEqual([]);
  });

  it("accepts every background pattern", () => {
    for (const p of backgroundPatterns) {
      expect(webRenderUnsupportedFeatures(pattern(p) && timelineWithBackground(pattern(p)))).toEqual([]);
    }
  });

  it("accepts a mesh background", () => {
    expect(
      webRenderUnsupportedFeatures(
        timelineWithBackground({ kind: "mesh", layout: "drift", ground: "#0b1020", fields: ["#3b6ef6"] }),
      ),
    ).toEqual([]);
  });
});

function timelineWithBackground(background: Background): Timeline {
  const { timeline } = buildTimeline({ body });
  timeline.sections.body.background = background;
  return timeline;
}
