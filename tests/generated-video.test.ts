import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkGeneratedPage,
  generatedPageRules,
  generatedPageShim,
  generatedVideoMaxBytes,
  strippedPage,
  withoutComments,
} from "@veyso/core";

/**
 * The gate a model-written page has to pass before it is rendered.
 *
 * The rules all protect one property: a frame must be a function of `t` and
 * nothing else. Veyso does not play a generated page, it seeks to a frame and
 * screenshots — so anything that draws from the wall clock is sampled at
 * whatever moment the screenshot landed on, and the result judders in a way
 * that reads as a broken encoder rather than as a bad page.
 *
 * The other half is that the page cannot reach out. There is no network in the
 * render container, so an external font or image is not a slow page, it is a
 * missing one.
 */

const FIXTURE = readFileSync(join(import.meta.dirname, "fixtures", "generated-page.html"), "utf8");

const page = (body: string) => `<body><script>window.render = function (t) { ${body} };</script></body>`;

describe("a page that may be rendered", () => {
  it("accepts the fixture, which is the page the harness is proven against", () => {
    // If this fails, the proof script is testing something the validator would
    // have refused in production — which is worse than either failing alone.
    expect(checkGeneratedPage(FIXTURE)).toEqual({ ok: true, problems: [] });
  });

  it("insists the page defines render", () => {
    // The only thing Veyso calls. Without it every frame is the same frame.
    const check = checkGeneratedPage("<body><script>var x = 1;</script></body>");
    expect(check.ok).toBe(false);
    expect(check.problems.map((problem) => problem.rule)).toContain("render");
  });

  it("accepts every declaration that actually lands on window", () => {
    // `function` and `var` at the top level become properties of `window`.
    for (const source of [
      "function render(t) {}",
      "var render = function (t) {};",
      "window.render = function (t) {};",
      "window.render = (t) => {};",
      'window["render"] = (t) => {};',
    ]) {
      expect(checkGeneratedPage(`<script>${source}</script>`).ok, source).toBe(true);
    }
  });

  /**
   * The check that earns its place. A real generation failed on exactly this:
   * the page defined a perfectly good `render`, with `const`, which does not
   * become `window.render` — so the shim could not call it and the video would
   * have been fifty seconds of nothing.
   */
  it("refuses const and let, which do not become window.render", () => {
    for (const source of ["const render = (t) => {};", "let render = function (t) {};"]) {
      const check = checkGeneratedPage(`<script>${source}</script>`);
      expect(check.ok, source).toBe(false);
      // And says precisely that, because the page looks correct to anyone
      // reading it and a vague message sends the retry nowhere.
      expect(check.problems[0].reason, source).toContain("does not put it on `window`");
    }
  });

  it("accepts const when it is also assigned to window", () => {
    expect(checkGeneratedPage("<script>const render = (t) => {}; window.render = render;</script>").ok).toBe(true);
  });

  it("refuses a page that mentions render only in prose", () => {
    // A page whose sole `render` is inside a comment passes a naive check and
    // then draws one motionless frame for the whole video.
    expect(checkGeneratedPage("<script>/* calls render(t) each frame */ var a = 1;</script>").ok).toBe(false);
  });
});

describe("what breaks frame sampling", () => {
  const forbidden: [string, string][] = [
    ["requestAnimationFrame", "requestAnimationFrame(step);"],
    ["setInterval", "setInterval(step, 16);"],
    ["setTimeout", "setTimeout(step, 16);"],
    ["Date.now", "var now = Date.now();"],
    ["performance.now", "var now = performance.now();"],
    ["new Date", "var now = new Date();"],
  ];

  it.each(forbidden)("refuses %s", (_name, body) => {
    const check = checkGeneratedPage(page(body));
    expect(check.ok).toBe(false);
    expect(check.problems.length).toBeGreaterThan(0);
  });

  it("refuses CSS that animates on its own clock", () => {
    // These are the subtle ones. The page looks right in a browser and is
    // wrong in every captured frame, because the animation's phase at
    // screenshot time is not something the renderer decides.
    for (const css of [
      "<style>@keyframes spin { to { rotate: 360deg; } }</style>",
      "<style>.card { transition: opacity 300ms; }</style>",
      "<style>.card { animation: spin 2s linear infinite; }</style>",
    ]) {
      expect(checkGeneratedPage(`${css}<script>function render(t) {}</script>`).ok, css).toBe(false);
    }
  });
});

describe("what reaches outside the sandbox", () => {
  it("refuses a page that fetches anything", () => {
    for (const body of ["fetch('/data.json');", "new XMLHttpRequest();", "new WebSocket('ws://x');"]) {
      expect(checkGeneratedPage(page(body)).ok, body).toBe(false);
    }
  });

  it("refuses external assets, which cannot be fetched at all", () => {
    // Not slow — absent. The container has no outbound network, so a font from
    // a CDN is a page drawn in Liberation Sans.
    for (const markup of [
      '<link href="https://fonts.googleapis.com/css2?family=X" rel="stylesheet">',
      '<img src="//cdn.example.com/logo.png">',
      "<style>@font-face { src: url(https://example.com/a.woff2); }</style>",
    ]) {
      expect(checkGeneratedPage(`${markup}<script>function render(t) {}</script>`).ok, markup).toBe(false);
    }
  });

  it("allows a data: URI, which is how an image is supposed to arrive", () => {
    const markup = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
    expect(checkGeneratedPage(`${markup}<script>function render(t) {}</script>`).ok).toBe(true);
  });

  it("refuses a page too large to be a video", () => {
    const huge = `<script>function render(t) {}</script><!--${"x".repeat(generatedVideoMaxBytes)}-->`;
    const check = checkGeneratedPage(huge);
    expect(check.ok).toBe(false);
    expect(check.problems.map((problem) => problem.rule)).toContain("size");
  });
});

describe("what the check must not refuse", () => {
  /**
   * The failure every source check has, and the one this file exists to keep
   * shut. A page that explains why it avoids `setInterval` is a better page
   * than one that says nothing, and rejecting it for saying so pushes a good
   * generation to the fallback.
   */
  it("ignores the rules when they appear in a comment", () => {
    const html = `<body><script>
      /* No setInterval, no requestAnimationFrame: every value comes from t. */
      // Also no CSS transition: anything, for the same reason.
      function render(t) { document.body.style.opacity = String(t); }
    </script></body>`;
    expect(checkGeneratedPage(html)).toEqual({ ok: true, problems: [] });
  });

  it("ignores the rules when they appear in copy on screen", () => {
    // "transition" is an ordinary English word, and a launch video about a
    // migration tool is entitled to put it on the screen.
    const html = `<body><script>
      var LINES = ["A transition: handled", "No animation: required"];
      function render(t) { document.title = LINES[0]; }
    </script></body>`;
    expect(checkGeneratedPage(html)).toEqual({ ok: true, problems: [] });
  });

  it("ignores a commented-out external link", () => {
    // The markup rules see string literals, so they have to be kept off
    // comments some other way. A page that left a CDN link commented out is
    // not a page that fetches it.
    const html = `<!-- <link href="https://fonts.googleapis.com/css2"> -->
      <script>function render(t) {}</script>`;
    expect(checkGeneratedPage(html)).toEqual({ ok: true, problems: [] });
  });

  it("strips comments and string contents and nothing else", () => {
    const stripped = strippedPage(`var a = "setInterval"; /* fetch( */ var b = 2; // Date.now\nvar c = 3;`);
    expect(stripped).not.toContain("setInterval");
    expect(stripped).not.toContain("fetch(");
    expect(stripped).not.toContain("Date.now");
    // The code itself survives.
    expect(stripped).toContain("var b = 2;");
    expect(stripped).toContain("var c = 3;");
  });

  it("keeps attribute values when only comments are removed", () => {
    // The markup view. Losing these is exactly the bug above.
    const markup = withoutComments(`<!-- gone --><img src="https://example.com/a.png">`);
    expect(markup).toContain("https://example.com/a.png");
    expect(markup).not.toContain("gone");
  });
});

describe("how a rejection is reported", () => {
  it("collects every problem rather than stopping at the first", () => {
    // The whole list is what a retry needs. Fixing one rule and failing the
    // next is two generations where one would have done.
    const check = checkGeneratedPage(page("setInterval(f, 16); fetch('/a'); var n = Date.now();"));
    expect(check.problems.length).toBeGreaterThanOrEqual(3);
  });

  it("says which view of the page each rule is matched against", () => {
    // The distinction is load-bearing and was got wrong once: an HTML
    // attribute value is a string literal, so scanning a Google Fonts link
    // against the string-stripped source saw `href=""` and passed it.
    for (const rule of generatedPageRules) {
      expect(["code", "markup"], String(rule.pattern)).toContain(rule.scan);
    }
  });

  it("gives every rule a reason a model could act on", () => {
    // These strings are sent back on a retry. A rule that only says "not
    // allowed" produces a re-roll rather than a correction.
    for (const rule of generatedPageRules) {
      expect(rule.reason.length, String(rule.pattern)).toBeGreaterThan(40);
    }
  });
});

describe("the shim, which owns the frame protocol", () => {
  /**
   * The model is asked for `render(t)` and nothing else, because the protocol
   * is the one part that cannot be slightly wrong — a page that acknowledges
   * the wrong frame, or forgets to acknowledge, stalls the entire render.
   */
  it("calls the page's render and nothing else", () => {
    expect(generatedPageShim).toContain("window.render(time)");
    expect(generatedPageShim).toContain("draw(data.time)");
  });

  it("carries the frame number back", () => {
    // Without it, a late reply for the previous frame releases this one and
    // every screenshot lands one frame behind — consistently, and invisibly.
    expect(generatedPageShim).toMatch(/frame:\s*frame/);
  });

  it("flushes layout before answering", () => {
    // Otherwise the screenshot races the frame that was just drawn.
    expect(generatedPageShim).toContain("offsetHeight");
  });

  it("waits for fonts before announcing itself", () => {
    // Faces are inlined, but decoding still costs a turn of the event loop.
    // Announcing early means frame 0 alone is drawn in a fallback face.
    expect(generatedPageShim).toContain("document.fonts");
  });

  it("reports a throwing page instead of drawing nothing", () => {
    // A page that throws must fail the render loudly. A black video that
    // encodes cleanly is the one failure the caller's fallback cannot catch.
    expect(generatedPageShim).toContain("failed");
  });
});
