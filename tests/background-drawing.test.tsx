import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { backgroundPatterns, meshLayouts, type BackgroundPattern } from "@veyso/core";
import { MeshLayer, PatternLayer } from "@veyso/remotion";

/**
 * What the backgrounds are actually made of.
 *
 * There are two renderers, and only one of them is Chrome. The worker runs
 * headless Chrome and screenshots it, so all of CSS works. The browser's
 * exporter cannot ask Chrome for its painted output — no browser API hands
 * live DOM to a canvas — so `@remotion/web-renderer` re-implements CSS
 * painting with Canvas 2D calls, and it only implements what somebody wrote:
 * a `background-image` is drawn only when it parses as a `linear-gradient`.
 *
 * Everything else is dropped *silently*. A Glow background exported as a black
 * frame, and mesh, dots, hatch, grid and Corner were all quietly wrong without
 * anybody noticing. Nothing threw. The video was simply not what was designed.
 *
 * So this asserts the shape of the markup rather than how it looks: no CSS
 * background value that the exporter would drop, and the drawn parts present
 * as SVG — which it does not re-implement either, because it serialises the
 * element and lets Chrome rasterise it.
 */
const DROPPED_BY_THE_EXPORTER = [
  // Only `linear-gradient` is parsed, and only as a `background-image`.
  /radial-gradient/,
  // "linear-gradient(" is found *inside* this word, so the repeat is lost and
  // one stretched gradient is drawn across the whole frame. Worse than being
  // dropped, because it draws something plausible.
  /repeating-linear-gradient/,
  /conic-gradient/,
  // Not a gradient, but the same class of silent loss.
  /backdrop-filter/,
];

const from = "#3b6ef6";
const to = "#0b1020";
const size = { width: 1920, height: 1080 };

function markupFor(pattern: BackgroundPattern): string {
  return renderToStaticMarkup(<PatternLayer pattern={pattern} from={from} to={to} size={size} />);
}

describe("what a pattern is drawn with", () => {
  for (const pattern of backgroundPatterns) {
    it(`draws ${pattern} without anything the exporter drops`, () => {
      const markup = markupFor(pattern);
      for (const banned of DROPPED_BY_THE_EXPORTER) {
        expect(markup).not.toMatch(banned);
      }
    });
  }

  it("draws the six that used to fail as SVG", () => {
    // These are the ones that were a radial gradient or a repeat. If one of
    // them goes back to being CSS, it renders wrong in the browser again.
    for (const pattern of ["glow", "corner", "dots", "hatch", "grid"] as const) {
      expect(markupFor(pattern)).toContain("<svg");
    }
  });

  it("leaves the ones CSS can carry as CSS", () => {
    // Not everything needs to become SVG, and a `linear-gradient` in CSS is
    // drawn correctly by both renderers. Turning these into SVG would mean
    // re-deriving CSS's gradient-line geometry for no gain.
    for (const pattern of ["solid", "linear", "base", "panel", "band"] as const) {
      expect(markupFor(pattern)).not.toContain("<svg");
    }
  });

  it("gives every SVG a size, not just a percentage", () => {
    // Load-bearing. The exporter serialises the element and loads it through
    // `new Image()`; an SVG carrying only percentages has no intrinsic size,
    // so Chrome would rasterise it at its 300x150 default and the exporter
    // would letterbox that into the frame.
    expect(markupFor("glow")).toContain('width="1920"');
    expect(markupFor("glow")).toContain('height="1080"');
  });

  it("falls back to percentages when nobody knows the size", () => {
    // The editor's thumbnails, which are laid out by the DOM and never
    // rasterised, so percentages are right there.
    const markup = renderToStaticMarkup(<PatternLayer pattern="glow" from={from} to={to} />);
    expect(markup).toContain('width="100%"');
  });
});

describe("what a mesh is drawn with", () => {
  for (const layout of meshLayouts) {
    it(`draws ${layout} without anything the exporter drops`, () => {
      const markup = renderToStaticMarkup(
        <MeshLayer layout={layout} ground={to} fields={[from, "#f6a93b"]} size={size} />,
      );
      for (const banned of DROPPED_BY_THE_EXPORTER) expect(markup).not.toMatch(banned);
      expect(markup).toContain("<radialGradient");
    });
  }

  it("gives each field its own gradient", () => {
    const markup = renderToStaticMarkup(
      <MeshLayer layout="drift" ground={to} fields={[from, "#f6a93b", "#f63b8e"]} size={size} />,
    );
    // Drift has four blobs. One shared gradient would draw one blob four times.
    expect(markup.match(/<radialGradient/g)).toHaveLength(4);
  });

  it("keeps the ids apart, so two backgrounds in one document do not collide", () => {
    // The head, body and end cards are three of these in one document. A
    // repeated `<defs>` id means all three take the first one's gradient.
    const one = renderToStaticMarkup(
      <div>
        <MeshLayer layout="drift" ground={to} fields={[from]} size={size} />
        <MeshLayer layout="bloom" ground={to} fields={[from]} size={size} />
      </div>,
    );
    const ids = [...one.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses no colons in those ids", () => {
    // React's own ids carry them. Legal in the DOM, but this markup is
    // serialised into a data URL and read back as `url(#...)`.
    expect(renderToStaticMarkup(<MeshLayer layout="drift" ground={to} fields={[from]} size={size} />)).not.toMatch(
      /id="[^"]*:/,
    );
  });
});
