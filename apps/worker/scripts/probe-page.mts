import { readFileSync } from "node:fs";
import { probeGeneratedPage } from "@veyso/renderer";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";
import { launchPageSeconds, launchTemplates } from "@veyso/core";

/** Sweep a page that is already on disk, without paying for a generation. */
const file = process.argv[2];
const templateId = process.argv[3] ?? "terminal";
const template = launchTemplates.find((one) => one.id === templateId) ?? launchTemplates[0];

const started = Date.now();
const probe = await probeGeneratedPage({
  html: readFileSync(file, "utf8"),
  fontFaceCss: inlineFontFaces(Object.values(template.fonts), [400, 500, 700]),
  durationInSeconds: launchPageSeconds,
});

console.info(`sampled ${probe.sampled} times in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.info(probe.ok ? "OK — the page survives every moment" : `FAILED — ${probe.failure}`);
process.exitCode = probe.ok ? 0 : 1;
