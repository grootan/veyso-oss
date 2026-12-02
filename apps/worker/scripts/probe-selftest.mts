import { readFileSync } from "node:fs";
import { probeGeneratedPage } from "@veyso/renderer";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";
import { launchPageSeconds, launchTemplates } from "@veyso/core";

/**
 * Does the probe actually catch what it claims to?
 *
 * It is the thing standing between a broken generation and a wasted render,
 * and it had only ever been run against one real page — where it happened to
 * find something. A check that has only ever seen a true positive is not a
 * check yet. These two fixtures pin both answers: a page that survives every
 * moment must pass, and a page that breaks at a time we chose must be caught,
 * at that time.
 *
 * Not in the unit suite: it needs a browser and the Remotion bundle, which is
 * seconds per run and the wrong shape for a test file that answers in
 * milliseconds.
 */
const fontFaceCss = inlineFontFaces(Object.values(launchTemplates[2].fonts), [400, 500, 700]);
const probe = (file: string) =>
  probeGeneratedPage({
    html: readFileSync(new URL(`../../../tests/fixtures/${file}`, import.meta.url), "utf8"),
    fontFaceCss,
    durationInSeconds: launchPageSeconds,
  });

let failed = 0;
const check = (name: string, ok: boolean, detail: string) => {
  console.info(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${detail}`}`);
  if (!ok) failed += 1;
};

const good = await probe("generated-page.html");
check("a sound page survives every moment", good.ok, good.failure ?? "");

const bad = await probe("generated-page-breaks.html");
check("a page that throws is caught", !bad.ok, "the probe passed a page that throws");

/**
 * The fixture breaks at exactly 50.0s — `(t - 20) / 30` reaches 1.0 there, and
 * `Math.floor(1.0 * 3)` indexes one past a three-element array. The probe
 * samples four times a second, so the first failure it can report is the first
 * sample at or after 50.0.
 */
const firstFailure = Number(/at ([\d.]+)s/.exec(bad.failure ?? "")?.[1] ?? NaN);
check(
  "it names when, not just that",
  firstFailure >= 50 && firstFailure < 50.3,
  `expected the first failure just after 50.0s, got ${firstFailure}`,
);

process.exitCode = failed ? 1 : 0;
