/**
 * Renders the YouTube channel banner.
 *
 *   pnpm brand:youtube
 *
 * The same machinery as the store tiles — headless Chrome, the app's own
 * `.woff2` inlined — for the same reason: a brand image set in a different
 * typeface than the product reads as a stock template.
 *
 * What makes this one different is that three devices crop it differently, and
 * YouTube publishes the numbers:
 *
 *   TV       2048 × 1152   all of it
 *   Desktop  2048 ×  338   the full width, centre band only
 *   Mobile   1235 ×  338   the centre band, and only its middle
 *
 * So anything that has to be read lives inside 1235 × 338 dead centre, and the
 * rest is decoration that is allowed to be cropped. A banner designed without
 * that rule looks correct in the upload preview and loses its wordmark on a
 * phone, which is where most people meet a channel.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "apps/site/public/brand");

const WIDTH = 2048;
const HEIGHT = 1152;
/** YouTube's own figure for this upload size. Everything readable goes inside it. */
const SAFE = { width: 1235, height: 338 };

/** The face the product is set in, resolved through the app that ships it. */
function spaceGrotesk() {
  const require = createRequire(join(root, "apps/web/package.json"));
  const file = require.resolve("@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2");
  return readFileSync(file).toString("base64");
}

function resolveChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const home = process.env.HOME ?? "";
  for (const cache of [join(home, "Library/Caches/ms-playwright"), join(home, ".cache/ms-playwright")]) {
    if (!existsSync(cache)) continue;
    const found = readdirSync(cache)
      .filter((entry) => entry.startsWith("chromium"))
      .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()))
      .flatMap((entry) => [
        join(cache, entry, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        join(cache, entry, "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        join(cache, entry, "chrome-linux/chrome"),
      ])
      .find((path) => existsSync(path));
    if (found) return found;
  }
  return undefined;
}

/** Same artwork as the extension icon; the tile is the ground, so it keeps its square. */
const MARK = (size) => `
  <svg width="${size}" height="${size}" viewBox="0 0 128 128" class="mark" aria-hidden="true">
    <defs>
      <filter id="lift" x="-25%" y="-25%" width="150%" height="150%">
        <feDropShadow dx="-1.8" dy="1.5" stdDeviation="2.2" flood-color="#4c1f00" flood-opacity="0.42"/>
      </filter>
    </defs>
    <rect width="128" height="128" rx="28" fill="#ff6900"/>
    <circle cx="64" cy="64" r="34" fill="#ffffff" filter="url(#lift)"/>
  </svg>`;

const html = (guides) => `
<style>
  @font-face {
    font-family: "Space Grotesk Variable";
    font-weight: 300 700;
    font-display: block;
    src: url(data:font/woff2;base64,${spaceGrotesk()}) format("woff2-variations");
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    /* The primary colour, lit from the top right — where the mark's own drop
       shadow says the light is. */
    background: radial-gradient(120% 150% at 84% -15%, #ff8331 0%, #ff6900 46%, #ee5c00 100%);
    color: #10151c;
    font-family: "Space Grotesk Variable", -apple-system, system-ui, sans-serif;
    display: flex; align-items: center; justify-content: center;
    -webkit-font-smoothing: antialiased;
  }

  /* Ink, not white. Contrast is symmetric, so white on #ff6900 is the same
     2.89:1 the stylesheet rejects in the other direction; ink is 6.35:1. */
  .safe {
    width: ${SAFE.width}px; height: ${SAFE.height}px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    text-align: center;
  }
  .lockup { display: flex; align-items: center; gap: 22px; }
  .mark { flex: none; display: block; filter: drop-shadow(-3px 4px 11px rgba(56, 18, 0, 0.42)); }
  .name { font-size: 104px; font-weight: 650; letter-spacing: -0.04em; line-height: 1; }
  .line {
    margin-top: 26px; font-size: 30px; font-weight: 500; letter-spacing: -0.012em;
    color: rgba(16, 21, 28, 0.82);
  }

  /* Only ever drawn for the proof sheet, never for the upload. */
  .guide { position: absolute; border: 2px dashed rgba(16,21,28,.55); }
  .guide b {
    position: absolute; top: -30px; left: 0; font-size: 18px; font-weight: 600;
    letter-spacing: .06em; text-transform: uppercase; color: rgba(16,21,28,.7);
  }
</style>
<div class="safe">
  <div class="lockup">
    ${MARK(104)}
    <div class="name">Veyso</div>
  </div>
  <div class="line">Product videos. Made in minutes.</div>
</div>
${
  guides
    ? `<div class="guide" style="width:${SAFE.width}px;height:${SAFE.height}px;left:${(WIDTH - SAFE.width) / 2}px;top:${(HEIGHT - SAFE.height) / 2}px"><b>mobile · 1235 × 338</b></div>
       <div class="guide" style="width:${WIDTH}px;height:${SAFE.height}px;left:0;top:${(HEIGHT - SAFE.height) / 2}px"><b>desktop · full width</b></div>`
    : ""
}`;

const browser = await chromium.launch({ executablePath: resolveChrome() });
await mkdir(out, { recursive: true });

for (const [name, guides] of [
  ["youtube-banner.png", false],
  // A proof sheet, not an upload. It is the only way to see whether the
  // wordmark survives a phone without uploading and looking.
  ["youtube-banner-safe-areas.png", true],
]) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  await page.setContent(html(guides));
  await page.evaluate(async () => {
    await document.fonts.ready;
    const family = "Space Grotesk Variable";
    const faces = [...document.fonts].filter((face) => face.family.replace(/"/g, "") === family);
    if (!faces.some((face) => face.status === "loaded")) throw new Error("Space Grotesk never loaded");
  });

  const staged = join(out, `.${name}`);
  await page.screenshot({ path: staged });
  await page.close();

  // Flattened, like the store tiles: an alpha channel in a brand image is one
  // more thing that can render differently somewhere.
  const final = join(out, name);
  await run("ffmpeg", ["-v", "error", "-y", "-i", staged, "-pix_fmt", "rgb24", final]);
  await rm(staged);

  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height,pix_fmt",
    "-of",
    "csv=p=0",
    final,
  ]);
  const [width, height, pixelFormat] = stdout.trim().split(",");
  if (Number(width) !== WIDTH || Number(height) !== HEIGHT) {
    throw new Error(`${name} came out ${width}x${height}, expected ${WIDTH}x${HEIGHT}`);
  }
  console.log(`  wrote ${name} — verified ${width}x${height} ${pixelFormat}`);
}

await browser.close();
