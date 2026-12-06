/**
 * Writes the two files GitHub Pages needs that the bundle does not contain.
 *
 *   node scripts/site-config.mjs apps/site/dist
 *
 * `config.js` carries the analytics key and host from the build's environment,
 * so a key is never tied to a bundle; blank values write blank strings, which
 * the site reads as "analytics off". `CNAME` tells Pages which domain to serve.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The script a page loads before the bundle. Never a template, never `undefined`. */
export function configJs(env) {
  const config = {
    posthogKey: env.VEYSO_POSTHOG_KEY?.trim() ?? "",
    posthogHost: env.VEYSO_POSTHOG_HOST?.trim() ?? "",
  };
  // `<` escaped so a value can never close the script tag it is served in.
  const json = JSON.stringify(config).replaceAll("<", "\\u003c");
  return `window.VEYSO_SITE_CONFIG = ${json};\n`;
}

export function writeSiteFiles(dir, env = process.env) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.js"), configJs(env), "utf8");
  writeFileSync(join(dir, "CNAME"), "veyso.io\n", "utf8");
}

// Only when run directly, so a test can import `configJs` without writing files.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node scripts/site-config.mjs <dist-dir>");
    process.exit(1);
  }
  writeSiteFiles(resolve(dir));
  console.log(`  wrote config.js and CNAME in ${dir}`);
}
