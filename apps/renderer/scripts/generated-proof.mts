import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { renderStill, selectComposition } from "@remotion/renderer";
import { getBundle } from "@veyso/renderer";
import { checkGeneratedPage } from "@veyso/core";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";

const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });

const html = readFileSync("tests/fixtures/generated-page.html", "utf8");
const check = checkGeneratedPage(html);
if (!check.ok) throw new Error(`fixture fails validation: ${JSON.stringify(check.problems)}`);

const fontFaceCss = inlineFontFaces(["JetBrains Mono"], [400, 700]);
console.info(
  `inlined faces: ${(fontFaceCss.match(/@font-face/g) ?? []).length}, ${Math.round(fontFaceCss.length / 1024)}KB`,
);
const inputProps = { html, fontFaceCss, durationInSeconds: 6 };
const serveUrl = await getBundle();
const composition = await selectComposition({ serveUrl, id: "GENERATED", inputProps });
console.info(`composition: ${composition.durationInFrames} frames @ ${composition.fps}fps`);

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);

// Frame 45 twice, with other frames rendered in between. If the driver leaks
// state across frames — a stale acknowledgement, a page that kept animating —
// the two will not match.
const plan = [0, 45, 90, 135, 45];
const hashes: string[] = [];
for (const [index, frame] of plan.entries()) {
  const output = `${OUT}/f${String(frame).padStart(4, "0")}-${index}.png`;
  await renderStill({ composition, serveUrl, output, frame, inputProps, chromiumOptions: { gl: "angle" } });
  hashes.push(digest(output));
  console.info(`frame ${frame} -> ${hashes[index]}`);
}

// The repeat of frame 45 is the last entry; its first render is index 1.
const repeated = plan.indexOf(45);
const deterministic = hashes[repeated] === hashes[hashes.length - 1];
console.info(`\ndeterministic: ${deterministic ? "YES" : "NO"}  (frame 45, rendered twice with three frames between)`);
console.info(`distinct frames: ${new Set(hashes.slice(0, 4)).size} of 4`);
if (!deterministic || new Set(hashes.slice(0, 4)).size !== 4) process.exitCode = 1;

// And the whole thing as video. Stills prove each frame is right; only the
// encode proves the sequence is smooth — judder from a driver that occasionally
// repeats or skips a frame is invisible in a still and obvious in playback.
const { renderMedia } = await import("@remotion/renderer");
const started = Date.now();
await renderMedia({
  composition,
  serveUrl,
  codec: "h264",
  outputLocation: `${OUT}/generated.mp4`,
  inputProps,
  chromiumOptions: { gl: "angle" },
});
console.info(`video: ${composition.durationInFrames} frames in ${Math.round((Date.now() - started) / 1000)}s`);
