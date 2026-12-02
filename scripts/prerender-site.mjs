/**
 * Writes the marketing site's pages out as real HTML.
 *
 *   pnpm site:prerender        # after `pnpm --filter @veyso/site build`
 *
 * The problem it solves, measured rather than assumed: strip the `<script>`
 * tags out of what veyso.io served and **nothing remained**. Not a thin page —
 * an empty `<div id="root">`. Every word of the headline, the pricing and the
 * FAQ existed only once a browser had run the bundle.
 *
 * Googlebot renders JavaScript and got there eventually. GPTBot, ClaudeBot,
 * PerplexityBot and OAI-SearchBot fetch raw HTML and do not, so to every
 * answer engine the site had no content to cite — which is not a ranking
 * problem to tune, it is an absence.
 *
 * A build step rather than a framework. Moving to Next or to a Vite SSG plugin
 * would rewrite how every page is authored to solve a problem that is really
 * "run the page once and keep what it produced" — and the repository already
 * drives a headless Chrome in two other scripts, so this is the third caller
 * of a thing that already works rather than a new dependency.
 *
 * React still hydrates on top. Nothing about the interactive page changes: the
 * bundle loads, mounts over the markup that is already there, and takes over.
 */
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/site/dist");

/**
 * Every address the site answers, which is the sitemap's list.
 *
 * Read from the sitemap rather than written out again, so a policy added
 * without a sitemap entry is prerendered by nobody and caught by the test that
 * ties the sitemap to `POLICIES` — one list, two consumers, and the failure
 * lands somewhere that names it.
 */
function routes() {
  const sitemap = readFileSync(join(dist, "sitemap.xml"), "utf8");
  const found = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]).pathname);
  if (found.length === 0) throw new Error("sitemap.xml lists no URLs; nothing to prerender");
  return found;
}

/**
 * A Chrome to render with, or nothing and let Playwright decide.
 *
 * The sibling scripts hunt only macOS's Playwright cache, which is fine when
 * the only machine running them is a laptop. This one also runs inside the
 * Docker build, where the browser lands in `~/.cache/ms-playwright` and that
 * lookup finds nothing — so it checks both and, failing both, returns
 * `undefined` and lets Playwright resolve its own install. Passing `undefined`
 * as `executablePath` is the same as not passing it.
 */
function resolveChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;

  const home = process.env.HOME ?? "";
  const caches = [join(home, "Library/Caches/ms-playwright"), join(home, ".cache/ms-playwright")];

  for (const cache of caches) {
    if (!existsSync(cache)) continue;
    const found = readdirSync(cache)
      .filter((entry) => entry.startsWith("chromium"))
      .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()))
      .flatMap((entry) => [
        join(cache, entry, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        join(cache, entry, "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        join(cache, entry, "chrome-linux/chrome"),
        join(cache, entry, "chrome-linux/headless_shell"),
      ])
      .find((path) => existsSync(path));
    if (found) return found;
  }

  return undefined;
}

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".xml": "application/xml",
  ".txt": "text/plain",
};

/**
 * `dist/` over HTTP, behaving the way nginx does.
 *
 * A file server rather than `file://` because the bundle is an ES module and
 * the browser refuses to load one from a file URL — and because the SPA
 * fallback is part of what is being captured.
 *
 * `/config.js` is answered here, since in a container nginx writes it from its
 * own environment and it does not exist on disk. The app address is the one a
 * default install runs at (the same fallback as `apps/site/src/appUrl.ts`):
 * whatever is served here is baked into the markup, so a placeholder would
 * publish a page whose every button pointed at nothing until the bundle loaded.
 */
function serve(port) {
  return new Promise((resolve) => {
    const server = createServer((request, response) => {
      const path = decodeURIComponent(request.url.split("?")[0]);

      if (path === "/config.js") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(
          `window.VEYSO_SITE_CONFIG={appUrl:"http://localhost:8080",interestEndpoint:"",posthogKey:"",posthogHost:""};`,
        );
        return;
      }

      const file = join(dist, path);
      const target = existsSync(file) && statSync(file).isFile() ? file : join(dist, "index.html");
      response.writeHead(200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream" });
      response.end(readFileSync(target));
    });
    server.listen(port, () => resolve(server));
  });
}

const PORT = 4318;
const server = await serve(PORT);
const browser = await chromium.launch({ executablePath: resolveChrome() });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

let written = 0;
try {
  for (const route of routes()) {
    await page.goto(`http://127.0.0.1:${PORT}${route}`, { waitUntil: "networkidle" });

    // Mounted, not merely loaded. `networkidle` says the requests finished; it
    // says nothing about React having rendered, and a snapshot taken between
    // the two is exactly the empty div this script exists to stop shipping.
    await page.waitForFunction(() => (document.querySelector("#root")?.childElementCount ?? 0) > 0, null, {
      timeout: 15_000,
    });

    const html = await page.evaluate(() => `<!doctype html>\n${document.documentElement.outerHTML}`);

    // Cheap and worth it: this is the one failure that would be invisible
    // afterwards, because a page with no text still looks like a page.
    const text = html
      .replace(/<script[\s\S]*?<\/script>/g, "")
      .replace(/<style[\s\S]*?<\/style>/g, "")
      .replace(/<[^>]+>/g, " ")
      .trim();
    if (text.length < 200) {
      throw new Error(`${route} rendered ${text.length} characters of text; something did not mount`);
    }

    // `/privacy.html`, not `/privacy/index.html`.
    //
    // A directory is what makes nginx's `$uri/` clause match, and matching it
    // means a 301 to the slashed form before anything is served — so the page
    // arrived at `/privacy/` while its own canonical said `/privacy`, and the
    // sitemap pointed at a redirect. A flat file with `try_files $uri
    // $uri.html` is served directly, at the address that was asked for.
    const out = route === "/" ? join(dist, "index.html") : join(dist, `${route.replace(/\/$/, "")}.html`);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, html, "utf8");

    const title = await page.title();
    console.log(`  ${route.padEnd(10)} ${String(text.length).padStart(6)} chars · ${title}`);
    written += 1;
  }
} finally {
  await browser.close();
  server.close();
}

console.log(`  prerendered ${written} page${written === 1 ? "" : "s"}`);
