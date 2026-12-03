import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RenderingProvider, useIsRendering } from "@veyso/remotion";

/**
 * Whether the composition knows it is being encoded.
 *
 * `FontGate` holds the render until the card's faces have downloaded, and it
 * only does that while rendering — in the editor the Player would stall on
 * every keystroke that changed a font. It asked
 * `getRemotionEnvironment().isRendering`.
 *
 * Under `@remotion/web-renderer` that is **false**. The composition renders
 * outside the environment context that renderer sets up, so `isRendering` and
 * `isClientSideRendering` both come back as the default — measured, not
 * guessed: a probe rendering a composition through the real `renderMediaOnWeb`
 * reported `[{ isRendering: false, isClientSideRendering: false }]`.
 *
 * The consequence was silent and intermittent. Nothing forced the faces to
 * download, so whether a frame got the right typeface came down to whether the
 * browser had happened to finish fetching it — and two renders of the same
 * composition disagreed.
 *
 * So the caller says so. It is the one thing that always knows.
 */
const Probe: React.FC = () => <span>{useIsRendering() ? "rendering" : "previewing"}</span>;

describe("knowing that this is an encode", () => {
  it("is false by default, which is the editor", () => {
    // The Player must not be held up. A preview that stalls on every font
    // change to buy correctness it does not need is a bad trade.
    expect(renderToStaticMarkup(<Probe />)).toContain("previewing");
  });

  it("is true when the caller says so", () => {
    // The browser export path, which cannot rely on Remotion's own answer.
    expect(
      renderToStaticMarkup(
        <RenderingProvider>
          <Probe />
        </RenderingProvider>,
      ),
    ).toContain("rendering");
  });

  it("stays true further down the tree", () => {
    // The gate is several layers below the provider in the real composition.
    expect(
      renderToStaticMarkup(
        <RenderingProvider>
          <div>
            <section>
              <Probe />
            </section>
          </div>
        </RenderingProvider>,
      ),
    ).toContain("rendering");
  });
});

/**
 * And that the browser export path actually says it.
 *
 * Source-read, because the alternative is standing up `renderMediaOnWeb` with
 * a real timeline and real assets — which tests the encoder rather than this
 * one line. The line is what was missing, and a missing provider is exactly
 * the kind of thing that comes back.
 */
describe("the browser export path", () => {
  it("wraps the composition in a rendering provider", () => {
    const text = readFileSync(join(import.meta.dirname ?? __dirname, "../apps/web/src/render/webRender.tsx"), "utf8");
    expect(text).toContain("<RenderingProvider>");
  });

  it("no longer leaves the gate to guess from the environment", () => {
    // `FontGate` asking Remotion directly is what was wrong. It may still ask
    // — that is right on the worker — but not *only*.
    const text = readFileSync(
      join(import.meta.dirname ?? __dirname, "../packages/remotion/src/components/Fonts.tsx"),
      "utf8",
    );
    expect(text).toContain("const rendering = useIsRendering();");
    expect(text).not.toContain("const rendering = getRemotionEnvironment().isRendering;");
  });
});
