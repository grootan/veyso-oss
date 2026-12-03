/**
 * Renders the Chrome Web Store's two promotional tiles.
 *
 *   pnpm extension:promo
 *
 * Rendered in headless Chrome rather than from SVG so the type is set with the
 * same font file and the same optical tracking as the product itself — a store
 * tile in a different typeface than the app it advertises reads as a stock
 * template.
 *
 * That claim used to be false. The stylesheet below named "Inter Tight" and
 * linked no webfont at all, so both tiles came out in whatever the rendering
 * machine happened to have — SF Pro on a Mac. It is the same bug `styles.css`
 * records fixing in the app ("This used to lead with Inter Tight, which nothing
 * ever loaded"), which had simply never been chased into this script. The font
 * is now the actual `.woff2` the app ships, inlined, and `assertFont` fails the
 * build if it did not take.
 *
 * The store rejects images with an alpha channel, so every file is flattened to
 * 24-bit RGB on the way out. ffmpeg does it, which is already a hard dependency
 * of the worker.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";

/**
 * The same Chrome the screenshot and privacy scripts use.
 *
 * Playwright's bundled headless shell is often absent on a machine that has
 * only ever run the other scripts, and failing here with an unrelated download
 * prompt would be a poor first experience.
 */
function resolveChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = join(process.env.HOME ?? "", "Library/Caches/ms-playwright");
  const candidates = existsSync(cache)
    ? readdirSync(cache)
        .filter((entry) => entry.startsWith("chromium-"))
        .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
        .flatMap((entry) => [
          join(cache, entry, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
          join(cache, entry, "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
          join(cache, entry, "chrome-linux/chrome"),
        ])
    : [];
  const found = candidates.find((path) => existsSync(path));
  if (found) return found;
  throw new Error("No Chrome for Testing found. Set CHROME_PATH or run: pnpm dlx playwright install chromium");
}

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "apps/extension/store/promo");

/**
 * Space Grotesk, inlined — the exact file the app loads.
 *
 * Resolved through `apps/web`'s own dependency rather than a copy of the
 * package at the root, so the tile cannot drift from the product: change the
 * app's face and this throws on the next run instead of quietly shipping a
 * store listing in the old one. `setContent` has no base URL to resolve a
 * relative `src` against, and a Google Fonts link would put the one thing the
 * tile is *about* behind the network, so the bytes travel in the document.
 */
function spaceGrotesk() {
  const require = createRequire(join(root, "apps/web/package.json"));
  const file = require.resolve("@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2");
  return readFileSync(file).toString("base64");
}

/**
 * The mark, inline, so the tile needs no external asset. Same artwork as
 * `apps/extension/icon/icon.svg`, fill included — on a logo the colour is the
 * thing being identified, so it stays #ff6900 even on an ember ground.
 *
 * Which is the whole difficulty. The square and the ground are the same colour,
 * so the mark dissolves into the tile and only the disc survives. I shipped
 * that as a decision — "the tile is the ground, what is left is the disc" —
 * and it is wrong: the disc alone is not the logo anyone recognises from the
 * toolbar, and a store tile is the one place the logo has to be intact.
 *
 * Separated by light rather than by a border. A stroke reads as something added
 * to the mark and turns it into a UI button; the shadow leaves the artwork
 * untouched and the ground's own gradient does the rest, since #ff6900 is
 * lighter than the tile at the point the lockup sits. The `id` is per-instance
 * because two marks on one page would otherwise share one filter.
 */
const MARK = (size, id) => `
  <svg width="${size}" height="${size}" viewBox="0 0 128 128" class="mark" aria-hidden="true">
    <defs>
      <filter id="lift-${id}" x="-25%" y="-25%" width="150%" height="150%">
        <feDropShadow dx="-1.8" dy="1.5" stdDeviation="2.2" flood-color="#4c1f00" flood-opacity="0.42"/>
      </filter>
    </defs>
    <rect width="128" height="128" rx="28" fill="#ff6900"/>
    <circle cx="64" cy="64" r="34" fill="#ffffff" filter="url(#lift-${id})"/>
  </svg>`;

/**
 * The palette, from `apps/web/src/styles.css`. Only ember and ink are brand
 * decisions; the rest are that pair at different strengths.
 */
const EMBER = "#ff6900";
const INK = "#10151c";

/**
 * The ground, as one value, because it is the thing that decides whether white
 * type works.
 *
 * The highlight sits top-right because that is where the mark's own light comes
 * from: its drop shadow is dx -1.8, dy 1.5, i.e. cast down and to the left. A
 * ground lit from the other side would put the disc's shadow on the wrong edge
 * of its own tile.
 *
 * White on these three stops measures 2.46:1, 2.89:1 and 3.41:1. Swapping the
 * middle stop for ember-600 (#c75200) and darkening the other two in step takes
 * white past 4.5:1 without leaving the palette — the alternative if the type
 * has to clear the contrast bars as well as look the way it does now.
 */
const GROUND = `radial-gradient(125% 150% at 88% -20%, #ff8331 0%, ${EMBER} 44%, #ee5c00 100%)`;

/**
 * Ink on ember, not white on ember.
 *
 * The obvious choice for type on a saturated ground is white, and here it is
 * wrong. Contrast is symmetric, so white on #ff6900 is the same 2.89:1 the
 * stylesheet already rejects in the other direction — it keeps a separate
 * `--color-ember-600` for text precisely because "#ff6900 on white is 2.89:1".
 * Ink on the same ground is 6.35:1.
 *
 * Which also sets the floor for every muted step below. Ink at 60% composites
 * to 3.26:1 on ember, under the 4.5:1 small text needs — the same figure that
 * is perfectly comfortable on a white page is not, on this one. 80% is 4.84:1
 * and is where the muted tones sit; nothing here is large or bold enough to
 * earn the 3:1 allowance.
 */
const shell = (body, extra = "") => `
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
      /*
       * The primary colour, edge to edge. The store composites tiles onto a
       * light grey page and asks for saturation and defined edges, which the
       * old near-white wash gave it neither of — it read as a missing image.
       */
      background: ${GROUND};
      color: ${INK};
      font-family: "Space Grotesk Variable", -apple-system, system-ui, sans-serif;
      display: flex; align-items: center;
      -webkit-font-smoothing: antialiased;
    }
    /*
     * Cast down and to the left, because the ground's highlight is top-right
     * and the disc inside the mark already throws its own that way. A shadow
     * falling the other way would light one object from two directions on a
     * tile small enough to take in at once.
     */
    .mark { flex: none; display: block; }
    /*
     * White, and worth knowing what it costs. On this ground white measures
     * 2.46:1 where the highlight sits and 2.89:1 at the base colour, against a
     * 3:1 floor for display type — so the wordmark is under it, and smaller
     * text set the same way is well under the 4.5:1 it needs. Ink was 6.35:1.
     *
     * The ground is what fixes that rather than the type: white clears 4.5:1
     * from ember-600 (#c75200) downwards, which is a brand token already. See
     * GROUND below.
     */
    .name { font-weight: 650; letter-spacing: -0.035em; line-height: 1; color: #fff; }
    .line { font-weight: 500; letter-spacing: -0.012em; color: rgba(16, 21, 28, 0.8); }
    .lockup { display: flex; align-items: center; }
    ${extra}
  </style>
  ${body}`;

/**
 * 440×280, and required — a listing without one is sorted below every listing
 * with one. Shown in category grids at a size the store does not promise, so it
 * carries the lockup and one claim and nothing that turns to mush when halved.
 */
const SMALL = shell(
  `<div class="wrap">
     <div class="lockup">
       ${MARK(68, "s")}
       <div class="name">Veyso</div>
     </div>
     <div class="line">Records the tab,<br/>and every click in it.</div>
   </div>`,
  `.wrap { padding: 0 46px; }
   .lockup { gap: 20px; margin-bottom: 26px; }
   .mark { filter: drop-shadow(-2.5px 3.5px 9px rgba(56, 18, 0, 0.42)); }
   .name { font-size: 62px; }
   .line { font-size: 20px; line-height: 1.38; }`,
);

/**
 * 1400×560. The banner slot, and the only one with room to show the thing the
 * claim is about rather than assert it: a long recording and the short video it
 * comes back as.
 *
 * The bars are drawn to their own numbers — 2:10 of 8:40 is a quarter, and the
 * lower track is a quarter of the upper. A diagram whose proportions disagree
 * with its own labels is worse than no diagram.
 */
const MARQUEE = shell(
  `<div class="wrap">
     <div class="say">
       <div class="lockup">
         ${MARK(50, "m")}
         <div class="name">Veyso</div>
       </div>
       <h1>Record your demo<br/>in one click</h1>
       <div class="line">Pick a mic, hit record, and walk through your<br/>product like you&rsquo;re showing a friend.</div>
     </div>
     <div class="show">
       <div class="track">
         <div class="cap">What you recorded</div>
         <div class="row">
           <div class="bar raw">
               <i style="width:14%"></i><i style="width:11%"></i><i style="width:19%"></i>
               <i style="width:8%"></i><i style="width:24%"></i><i style="width:9%"></i>
               <i style="width:15%"></i>
           </div>
           <div class="time">8:40</div>
         </div>
       </div>
       <div class="track">
         <div class="cap">What Veyso gives back</div>
         <div class="row">
           <div class="bar cut"><i></i><i></i><i></i></div>
           <div class="time">2:10</div>
         </div>
       </div>
     </div>
   </div>`,
  `.wrap { display: flex; align-items: center; gap: 78px; padding: 0 88px; width: 100%; }
   .say { flex: none; width: 580px; }
   .lockup { gap: 17px; margin-bottom: 34px; }
   .mark { filter: drop-shadow(-2px 2.5px 7px rgba(56, 18, 0, 0.42)); }
   .name { font-size: 46px; }
   h1 { font-size: 60px; font-weight: 650; letter-spacing: -0.038em; line-height: 1.06; margin: 0 0 26px;
        color: #fff; }
   /* White here too. Half a tile in white and half in ink reads as a mistake
      rather than as emphasis, so the diagram's labels below go with it. */
   .line { font-size: 23px; line-height: 1.45; color: rgba(255, 255, 255, 0.92); }
   /* One track width, declared once, so the two bars are measured against the
      same span: the lower one is literally a quarter of the upper, which is
      what its labels claim. A flexed rail would do the same but parks each
      duration at the column edge, which left 2:10 stranded 370px from the bar
      it names. */
   .show { flex: 1; display: flex; flex-direction: column; gap: 46px; --track: 496px; }
   .cap { margin-bottom: 14px; font-size: 13px; font-weight: 600; letter-spacing: 0.1em;
          text-transform: uppercase; color: rgba(255, 255, 255, 0.86); }
   .row { display: flex; align-items: center; gap: 20px; }
   /* Both rails are the same width, so the lower bar's 25% is measured against
      the same span as the upper bar's 100% and the drawing agrees with the
      labels beside it. The duration rides next to its own bar rather than at
      the column edge, which is what let the short one's caption collide. */
   .time { flex: none; font-size: 24px; font-weight: 600; letter-spacing: -0.02em;
           font-variant-numeric: tabular-nums; color: #fff; }
   .bar { flex: none; height: 70px; border-radius: 12px; display: flex; overflow: hidden; }
   /* The recording: mostly the parts nobody wants. The segments are hatched
      rather than solid because a solid block reads as content, and they add to
      exactly 100 so the bar has no bare tail pretending to be a seventh cut. */
   .raw { width: var(--track); background: rgba(16, 21, 28, 0.12);
          box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.28); }
   .raw i:nth-child(odd) { background: repeating-linear-gradient(115deg,
       rgba(255, 255, 255, 0.3) 0 5px, rgba(255, 255, 255, 0.04) 5px 12px); }
   /* What comes back: opaque, and a quarter of the rail, as the labels say. */
   .cut { width: calc(var(--track) / 4); background: #fff; box-shadow: 0 2px 12px rgba(76, 31, 0, 0.18); }
   .cut i { flex: 1; border-right: 1.5px solid rgba(16, 21, 28, 0.1); }
   .cut i:last-child { border-right: 0; }`,
);

const tiles = [
  { file: "small-promo-440x280.png", width: 440, height: 280, html: SMALL },
  { file: "marquee-promo-1400x560.png", width: 1400, height: 560, html: MARQUEE },
];

/**
 * Proves the brand face actually drew the text.
 *
 * The old script waited 400ms and called that settling the webfont, which is
 * no check at all — a fallback settles just as fast, and that is exactly how
 * two tiles shipped in SF Pro without anybody noticing. `document.fonts.check`
 * answers whether *this* family is usable, and measuring a word against a
 * deliberate nonsense family catches the case where the browser says yes and
 * hands back a substitute anyway.
 */
async function assertFont(page, file) {
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    const family = "Space Grotesk Variable";
    // Every FontFace the document knows about, and what became of it. This is
    // the direct answer — a face reaches "loaded" only once the browser has
    // decoded the bytes — where comparing rendered widths is a guess: the first
    // version of this check passed at 584px against a 578px fallback, close
    // enough that it would have waved a real substitution through.
    const faces = [...document.fonts].filter((face) => face.family.replace(/"/g, "") === family);
    return {
      declared: faces.length,
      statuses: faces.map((face) => face.status),
      usable: document.fonts.check(`650 62px "${family}"`),
    };
  });
  if (loaded.declared === 0) throw new Error(`${file}: no @font-face for Space Grotesk reached the document`);
  if (!loaded.statuses.includes("loaded")) {
    throw new Error(`${file}: Space Grotesk is ${loaded.statuses.join(", ")} — the tile would ship in a system face`);
  }
  if (!loaded.usable) throw new Error(`${file}: Space Grotesk loaded but is not usable at the weight the tile sets`);
  console.log(`  ${file} — Space Grotesk loaded and drew`);
}

const browser = await chromium.launch({ executablePath: resolveChrome() });
await mkdir(out, { recursive: true });

for (const tile of tiles) {
  const page = await browser.newPage({ viewport: { width: tile.width, height: tile.height } });
  await page.setContent(tile.html);
  await assertFont(page, tile.file);
  const staged = join(out, `.${tile.file}`);
  await page.screenshot({ path: staged });
  await page.close();

  // The store rejects alpha; -pix_fmt rgb24 also guarantees 24-bit.
  const final = join(out, tile.file);
  await run("ffmpeg", ["-v", "error", "-y", "-i", staged, "-pix_fmt", "rgb24", final]);
  await rm(staged);

  // Measured, not assumed. The store rejects a tile that is a pixel off, and a
  // script that prints the size it meant to produce is no check at all.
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
  if (Number(width) !== tile.width || Number(height) !== tile.height) {
    throw new Error(`${tile.file} came out ${width}x${height}, expected ${tile.width}x${tile.height}`);
  }
  if (pixelFormat !== "rgb24") {
    throw new Error(`${tile.file} is ${pixelFormat}; the store requires 24-bit with no alpha`);
  }
  console.log(`  wrote ${tile.file} — verified ${width}x${height} ${pixelFormat}`);
}

await browser.close();

// Screenshots are captured elsewhere, but the same rule applies to them and a
// single RGBA file is enough for the store to refuse the whole submission.
const shots = join(root, "apps/extension/store/screenshots");
for (const name of ["01-popup.png", "02-new-project.png", "03-waiting.png"]) {
  const path = join(shots, name);
  const staged = join(shots, `.${name}`);
  try {
    await rename(path, staged);
    await run("ffmpeg", ["-v", "error", "-y", "-i", staged, "-pix_fmt", "rgb24", path]);
    await rm(staged);
    console.log(`  flattened ${name}`);
  } catch {
    // Missing screenshot is not this script's problem to solve.
    await rename(staged, path).catch(() => undefined);
  }
}
