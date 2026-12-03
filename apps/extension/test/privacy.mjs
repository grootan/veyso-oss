/**
 * Pre-release check: the recorder must never capture what a user typed.
 *
 * This runs a real Chrome with the extension loaded, because the thing being
 * verified is the behaviour of a content script against live DOM events — a
 * unit test over a stubbed DOM would pass while the shipped extension leaked.
 *
 * It is deliberately not part of `pnpm test`: that suite must stay fast and
 * browser-free. Run it before packaging a release:
 *
 *   pnpm extension:verify
 *
 * Requires Veyso's web app running on http://localhost:5173, since the
 * content script only injects into http(s) pages.
 */
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require_ = createRequire(import.meta.url);
const EXTENSION = dirname(dirname(fileURLToPath(import.meta.url)));
const PORTAL = process.env.PORTAL_URL ?? "http://localhost:5173/dashboard";

const SECRETS = {
  password: "hunter2-SuperSecret!",
  card: "4111111111111111",
  email: "person@example.com",
};

/**
 * Finds a Chrome that can load an unpacked extension.
 *
 * Branded Chrome 137+ ignores `--load-extension`, so the everyday browser on
 * the machine cannot be used. Chrome for Testing still honours it, and
 * Playwright keeps copies in its cache — newest first.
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

  throw new Error(
    "No Chrome for Testing found. Run `pnpm dlx playwright install chromium`, or set CHROME_PATH.\n" +
      "Branded Chrome will not work: it ignores --load-extension from version 137.",
  );
}

function resolvePlaywright() {
  for (const specifier of ["playwright", "playwright-core"]) {
    try {
      return require_(specifier);
    } catch {
      /* try the next one */
    }
  }
  throw new Error("Playwright is not installed. Run: pnpm dlx playwright install chromium");
}

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
};

const { chromium } = resolvePlaywright();
const profile = await mkdtemp(join(tmpdir(), "recorder-privacy-"));

const context = await chromium.launchPersistentContext(profile, {
  headless: false, // Extensions do not load in headless Chrome.
  executablePath: resolveChrome(),
  args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`, "--no-sandbox"],
});

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const page = await context.newPage();
  await page.goto(PORTAL, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);

  const tabs = await worker.evaluate(async () => (await chrome.tabs.query({})).map((t) => ({ id: t.id, url: t.url })));
  const tabId = tabs.find((tab) => tab.url?.startsWith("http"))?.id;
  if (tabId === undefined) throw new Error("no http tab for the content script");

  const startRecording = () =>
    worker.evaluate(
      async (id) => chrome.tabs.sendMessage(id, { type: "recording:started", startedAt: Date.now() }),
      tabId,
    );
  const stopRecording = () =>
    worker.evaluate(async (id) => chrome.tabs.sendMessage(id, { type: "recording:stopped" }), tabId);

  // No <form>: submitting would navigate and destroy the content script before
  // the captured actions could be read back.
  const mountForm = () =>
    page.evaluate(() => {
      document.getElementById("recorder-privacy-fixture")?.remove();
      document.body.insertAdjacentHTML(
        "afterbegin",
        `<div id="recorder-privacy-fixture" style="position:fixed;top:0;left:0;z-index:99999;background:#fff;padding:20px">
           <input id="email" type="text" placeholder="Work email" />
           <input id="pw" type="password" />
           <input id="card" type="text" name="cc-number" placeholder="Card number" />
           <input id="go" type="submit" value="Save" />
         </div>`,
      );
    });

  // 1. Typed values -----------------------------------------------------------
  await mountForm();
  await startRecording();

  for (const [selector, value] of [
    ["#email", SECRETS.email],
    ["#pw", SECRETS.password],
    ["#card", SECRETS.card],
  ]) {
    await page.click(selector);
    await page.type(selector, value, { delay: 5 });
    await page.waitForTimeout(1100); // exceed the typing debounce so it flushes
  }
  await page.click("#go");
  await page.waitForTimeout(300);

  const typed = await stopRecording();
  const typedBlob = JSON.stringify(typed.actions);

  for (const [what, secret] of Object.entries(SECRETS)) {
    check(`typed ${what} is not captured`, !typedBlob.includes(secret));
  }
  check("field labels are still captured", typedBlob.includes("Work email") && typedBlob.includes("Card number"));
  check("button captions are still captured", typedBlob.includes("Save"));

  // 2. Autofilled values ------------------------------------------------------
  // The dangerous case: a password manager fills the field, then the user
  // clicks it during the demo. Reading `value` here leaked the whole secret.
  await mountForm();
  await page.evaluate((secret) => {
    document.getElementById("pw").value = secret;
  }, SECRETS.password);

  await startRecording();
  await page.click("#pw");
  await page.waitForTimeout(300);
  const autofilled = await stopRecording();

  check(
    "autofilled password is not captured on click",
    !JSON.stringify(autofilled.actions).includes(SECRETS.password),
    `label=${JSON.stringify(autofilled.actions[0]?.label)}`,
  );
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}

console.log(failures.length === 0 ? "\nprivacy checks passed" : `\n${failures.length} FAILED: ${failures.join(", ")}`);
process.exit(failures.length === 0 ? 0 : 1);
