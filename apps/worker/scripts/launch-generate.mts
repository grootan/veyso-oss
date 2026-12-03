import { mkdirSync, writeFileSync } from "node:fs";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { getBundle, probeGeneratedPage } from "@veyso/renderer";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";
import { AnthropicLaunchProvider, LAUNCH_PAGE_MODEL } from "@veyso/providers";
import { launchPageSeconds, launchTemplates, pickLaunchTemplate, type LaunchLogo } from "@veyso/core";

/**
 * The whole chain, once: brief -> Opus -> page -> video.
 *
 * Every part of this is unit-tested apart from the part that matters most —
 * whether a model handed this prompt actually writes a page that passes
 * validation and renders into something worth sending somebody.
 */
const OUT = process.argv[2];
const forced = process.argv[3];
mkdirSync(OUT, { recursive: true });

const template = forced
  ? (launchTemplates.find((one) => one.id === forced) ?? pickLaunchTemplate())
  : pickLaunchTemplate();

const logo: LaunchLogo = {
  kind: "wordmark",
  text: "Veyso",
  family: "Space Grotesk",
  matched: true,
  wanted: "Space Grotesk Variable",
};

const FONT_CSS = inlineFontFaces(Object.values(template.fonts), [400, 500, 700]);
const provider = new AnthropicLaunchProvider(process.env.ANTHROPIC_API_KEY ?? "");
console.info(`template:   ${template.id} (${template.name})`);
console.info(`model:      ${LAUNCH_PAGE_MODEL}`);

const startedAt = Date.now();
const page = await provider.writeLaunchPage({
  maxAttempts: Number(process.env.LAUNCH_MAX_ATTEMPTS ?? 2),
  /**
   * The page is swept before it is rendered. Static rules cannot see a fault
   * that only appears when a particular moment is asked for, and finding one
   * during the real render means discovering it after hundreds of frames.
   */
  verify: async (html) => {
    const probe = await probeGeneratedPage({ html, fontFaceCss: FONT_CSS, durationInSeconds: launchPageSeconds });
    console.info(`           probe: ${probe.sampled} moments, ${probe.ok ? "all drew" : probe.failure}`);
    return probe.ok
      ? []
      : [
          {
            rule: "runtime",
            reason: `The page throws while drawing: ${probe.failure}. Every moment from 0 to ${launchPageSeconds} seconds must draw without error.`,
          },
        ];
  },
  onAttempt: ({ attempt, html, problems, stopReason, rawLength, outputTokens, blocks }) => {
    writeFileSync(`${OUT}/attempt-${attempt}.html`, html);
    console.info(
      `attempt ${attempt}: stop=${stopReason} raw=${rawLength}B html=${html.length}B out=${outputTokens} tokens blocks=[${blocks.join(", ")}]`,
    );
    console.info(`           ${problems.length ? problems.map((p) => p.reason).join(" | ") : "VALID"}`);
  },
  product: {
    name: "Veyso",
    url: "veyso.io",
    description:
      "upload a rough screen recording and Veyso cuts the dead air, writes the script and narrates it, giving SaaS teams with no video person a finished product demo in minutes",
  },
  template,
  logo,
  fonts: [],
});

console.info(
  `generated:  ${Math.round((Date.now() - startedAt) / 1000)}s, ${Math.round(page.html.length / 1024)}KB, attempt ${page.attempts}`,
);
if (page.corrected.length) {
  console.info(`corrected:  ${page.corrected.map((problem) => problem.rule).join(", ")}`);
}
console.info(`tokens:     ${page.usage.inputTokens} in, ${page.usage.outputTokens} out`);
writeFileSync(`${OUT}/page.html`, page.html);

const fontFaceCss = FONT_CSS;
const inputProps = { html: page.html, fontFaceCss, durationInSeconds: launchPageSeconds };

const serveUrl = await getBundle();
const composition = await selectComposition({ serveUrl, id: "GENERATED", inputProps });

// Stills first. A page that throws fails the render, and finding that out
// after one frame is cheaper than after fifteen hundred.
for (const [name, second] of [
  ["1-hook", 3],
  ["2-problem", 11],
  ["3-turn", 18],
  ["4-product", 30],
  ["5-proof", 43],
  ["6-close", 49],
] as const) {
  await renderStill({
    composition,
    serveUrl,
    output: `${OUT}/${name}.png`,
    frame: Math.round(second * composition.fps),
    inputProps,
    chromiumOptions: { gl: "angle" },
  });
}
console.info("stills:     6 rendered");

const renderStarted = Date.now();
await renderMedia({
  composition,
  serveUrl,
  codec: "h264",
  outputLocation: `${OUT}/launch.mp4`,
  inputProps,
  chromiumOptions: { gl: "angle" },
});
console.info(
  `rendered:   ${composition.durationInFrames} frames in ${Math.round((Date.now() - renderStarted) / 1000)}s`,
);
