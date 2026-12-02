import { mkdirSync } from "node:fs";
import { renderStill, selectComposition } from "@remotion/renderer";
import { getBundle } from "@veyso/renderer";
import { sampleLaunchBrief } from "@veyso/remotion";
import { launchStyles, type LaunchStyle } from "@veyso/core";

const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });

// Mid-beat frames, chosen so every section is caught with its motion settled
// rather than mid-entrance — a still of a word halfway through rising tells
// you nothing about whether the design works.
const SHOTS: [string, number][] = [
  ["1-hook", 150],
  ["2-problem", 900],
  ["3-turn", 1290],
  ["4-steps", 2040],
  ["5-proof", 2760],
  ["6-close", 2955],
];

const serveUrl = await getBundle();

for (const style of launchStyles as readonly LaunchStyle[]) {
  const brief = { ...sampleLaunchBrief, style };
  const composition = await selectComposition({ serveUrl, id: "LAUNCH", inputProps: { brief } });
  for (const [name, frame] of SHOTS) {
    await renderStill({
      composition,
      serveUrl,
      output: `${OUT}/${style}-${name}.png`,
      frame,
      inputProps: { brief },
      chromiumOptions: { gl: "angle" },
    });
    console.info(`${style}/${name}`);
  }
}
