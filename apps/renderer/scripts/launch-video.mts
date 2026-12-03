import { mkdirSync } from "node:fs";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { getBundle } from "@veyso/renderer";
import { sampleLaunchBrief } from "@veyso/remotion";
import type { LaunchStyle } from "@veyso/core";

const OUT = process.argv[2];
const styles = (process.argv.slice(3).length ? process.argv.slice(3) : ["neon"]) as LaunchStyle[];
mkdirSync(OUT, { recursive: true });

const serveUrl = await getBundle();

for (const style of styles) {
  const brief = { ...sampleLaunchBrief, style };
  const composition = await selectComposition({ serveUrl, id: "LAUNCH", inputProps: { brief } });
  const started = Date.now();
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    outputLocation: `${OUT}/launch-${style}.mp4`,
    inputProps: { brief },
    chromiumOptions: { gl: "angle" },
    onProgress: ({ progress }) => {
      if (Math.round(progress * 100) % 20 === 0) process.stdout.write(`\r${style} ${Math.round(progress * 100)}%   `);
    },
  });
  console.info(`\n${style}: ${Math.round((Date.now() - started) / 1000)}s`);
}
