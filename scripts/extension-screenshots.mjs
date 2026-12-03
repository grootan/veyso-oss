/**
 * Generates Chrome Web Store screenshots at the required 1280x800.
 *
 * The popup is only 296px wide, so shooting it at 1280x800 would be a small
 * panel marooned in empty space. It is instead rendered inside a host page that
 * places it on the product's own background — the same trick the store listings
 * of most extensions use, and honest, since it is a real screenshot of the real
 * popup rather than a mockup.
 *
 *   pnpm extension:screenshots        (needs Veyso running)
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require_ = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const EXTENSION = join(root, "apps/extension");
const OUT = join(EXTENSION, "store/screenshots");
const PORTAL = process.env.PORTAL_URL ?? "http://localhost:5173";
const API = process.env.API_URL ?? "http://localhost:3000";

const SIZE = { width: 1280, height: 800 };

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

const { chromium } = require_("playwright");
await mkdir(OUT, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "recorder-shots-"));

const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: resolveChrome(),
  viewport: SIZE,
  args: [
    `--disable-extensions-except=${EXTENSION}`,
    `--load-extension=${EXTENSION}`,
    "--no-sandbox",
    // A synthetic input so the level meter has a waveform to draw.
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});

const shots = [];

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).host;

  // 1. The popup, on the product's background ---------------------------------
  // The popup is shot for real at its own size, then composited. An iframe
  // cannot be used: chrome-extension:// pages are blocked unless listed in
  // web_accessible_resources, and exposing the popup to every page on the web
  // would be a poor trade for a screenshot.
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 296, height: 460 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForTimeout(2500);

  // Chrome's fake microphone emits a tone in bursts, so a screenshot taken at
  // an arbitrary moment can catch the meter mid-gap and show a flat grey line —
  // an accurate picture of nothing happening, and a poor advertisement. Wait
  // for a frame that is actually drawing signal before capturing.
  await popup
    .waitForFunction(
      () => {
        const canvas = document.getElementById("wave");
        if (!canvas) return true; // No meter on this build; nothing to wait for.
        const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
        // The live stroke is --scope, a light blue: strong blue, weaker red.
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 2] > 160 && data[i + 2] - data[i] > 40) return true;
        }
        return false;
      },
      { timeout: 8000 },
    )
    .catch(() => console.warn("  meter never showed signal — capturing anyway"));

  const popupShot = join(tmpdir(), "recorder-popup.png");
  await popup.screenshot({ path: popupShot, fullPage: true });
  const popupHeight = (await popup.evaluate(() => document.body.scrollHeight)) || 430;
  await popup.close();

  const backdrop = await context.newPage();
  await backdrop.setViewportSize(SIZE);
  await backdrop.setContent(`
    <style>
      html,body { margin:0; height:100%; background:#0b0d11;
        font-family:"Inter Tight",-apple-system,system-ui,sans-serif; }
      .wrap { height:100%; display:flex; align-items:center; justify-content:center; gap:96px; }
      .copy { width:420px; color:#eef2f7; }
      h1 { font-size:36px; line-height:1.14; letter-spacing:-0.025em; margin:0 0 16px; }
      p { font-size:16px; line-height:1.55; color:#8b97a8; margin:0; }
      .slot { width:296px; height:${popupHeight}px; }
    </style>
    <div class="wrap">
      <div class="copy">
        <h1>Record the tab,<br/>and what you clicked.</h1>
        <p>Pick a microphone, check the level, then record. Your narration becomes the script.</p>
      </div>
      <div class="slot"></div>
    </div>`);
  await backdrop.waitForTimeout(400);
  const slot = await backdrop.locator(".slot").boundingBox();
  const backdropShot = join(tmpdir(), "recorder-backdrop.png");
  await backdrop.screenshot({ path: backdropShot });
  await backdrop.close();

  execFileSync("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    backdropShot,
    "-i",
    popupShot,
    "-filter_complex",
    // A hairline edge so the popup reads as a panel rather than floating: its
    // background is the same colour as the backdrop.
    `[1]scale=296:-1[p];[0][p]overlay=${Math.round(slot.x)}:${Math.round(slot.y)}[o];` +
      `[o]drawbox=x=${Math.round(slot.x) - 1}:y=${Math.round(slot.y) - 1}:` +
      `w=298:h=${popupHeight + 2}:color=white@0.14:t=1`,
    join(OUT, "01-popup.png"),
  ]);
  shots.push(["01-popup.png"]);

  // 2. Where the recording starts in Veyso ------------------------------
  const newProject = await context.newPage();
  await newProject.setViewportSize(SIZE);
  await newProject.goto(`${PORTAL}/projects/new`, { waitUntil: "networkidle" });
  await newProject.waitForTimeout(1600);
  await newProject.fill('input[placeholder="Product demo"]', "Product demo").catch(() => {});
  await newProject.click('button.chip:has-text("Confident and direct")').catch(() => {});
  await newProject.screenshot({ path: join(OUT, "02-new-project.png") });
  shots.push(["02-new-project.png"]);

  // 3. The handover back to the extension --------------------------------------
  const created = await fetch(`${API}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Product demo" }),
  }).then((response) => response.json());

  const waiting = await context.newPage();
  await waiting.setViewportSize(SIZE);
  await waiting.goto(`${PORTAL}/projects/${created.id}?awaiting=recording`, { waitUntil: "networkidle" });
  await waiting.waitForTimeout(1400);
  await waiting.screenshot({ path: join(OUT, "03-waiting.png") });
  shots.push(["03-waiting.png"]);

  // Leave nothing behind in the user's project list.
  await fetch(`${API}/api/projects/${created.id}`, { method: "DELETE" });

  console.log(`wrote ${shots.length} screenshots to apps/extension/store/screenshots/`);
  for (const [name] of shots) console.log(`  ${name}`);
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
