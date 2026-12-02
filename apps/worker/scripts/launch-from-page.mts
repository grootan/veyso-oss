import { readFileSync, writeFileSync } from "node:fs";
import { prisma } from "@veyso/database";
import { createStorage } from "@veyso/media";
import { launchPageSeconds, launchTemplates } from "@veyso/core";
import { probeGeneratedPage, renderGeneratedPage, startAssetServer } from "@veyso/renderer";
import { ElevenLabsVoiceProvider } from "@veyso/providers";
import { defaultNarrationModel, launchWordBudget, narrationWordCount } from "@veyso/core";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";
import { landLaunchVideo } from "../src/launch.js";

/**
 * Everything after the model, from a page already on disk.
 *
 * The generation is the expensive half and the only half that needs API
 * credit. The other half — sweep, render, attach to a project, appear on the
 * dashboard as something you can click and download — is the half with a user
 * interface, and it should be testable without paying for a film every time.
 *
 * It lands the file through the same `landLaunchVideo` the real job uses, so
 * this cannot drift into testing something the pipeline does not do.
 *
 *   npx tsx apps/worker/scripts/launch-from-page.mts <page.html> [name] [template] [script.txt]
 *
 * A fourth argument is a voice-over script, spoken through ElevenLabs and laid
 * under the film — which is the half of narration that does not need a model
 * call, and therefore the half that can be checked without one.
 */
const [file, name = "Veyso", templateId = "terminal", scriptFile] = process.argv.slice(2);
if (!file) throw new Error("usage: launch-from-page.mts <page.html> [name] [template]");

const template = launchTemplates.find((one) => one.id === templateId) ?? launchTemplates[0];
const html = readFileSync(file, "utf8");
const fontFaceCss = inlineFontFaces(Object.values(template.fonts), [400, 500, 700]);

const project = await prisma.project.create({
  data: { name: `${name} launch video`, kind: "launch", status: "processing" },
});
console.info(`project:  ${project.id} (watch the dashboard — it should say "Creating intro video")`);

const probe = await probeGeneratedPage({ html, fontFaceCss, durationInSeconds: launchPageSeconds });
console.info(`probe:    ${probe.sampled} moments, ${probe.ok ? "all drew" : probe.failure}`);
if (!probe.ok) {
  // The job would fall back to a brief here. The point of this tool is the
  // page you gave it, so it stops and says why rather than quietly rendering
  // something else.
  await prisma.project.update({ where: { id: project.id }, data: { status: "failed" } });
  throw new Error("the page does not survive every moment; the card is marked failed");
}

const storage = createStorage();
const output = await storage.reserve(`launch-${project.id}.mp4`, "renders");

/** The voice, if one was asked for. */
let narrationUrl: string | undefined;
let assets: Awaited<ReturnType<typeof startAssetServer>> | null = null;
if (scriptFile) {
  const script = readFileSync(scriptFile, "utf8").trim();
  const budget = launchWordBudget(launchPageSeconds, defaultNarrationModel);
  console.info(`script:   ${narrationWordCount(script)} words (budget ${budget} on ${defaultNarrationModel})`);

  const voice = new ElevenLabsVoiceProvider(
    process.env.ELEVENLABS_API_KEY ?? "",
    process.env.ELEVENLABS_VOICE_ID?.trim() || "JBFqnCBsd6RMkjVDRZzb",
    defaultNarrationModel,
  );
  const spoken = await voice.generateSpeech({ text: script });
  const reserved = await storage.reserve(`narration-${project.id}.${spoken.extension}`, "renders");
  writeFileSync(reserved.path, spoken.audio);
  await reserved.commit();

  assets = await startAssetServer(storage);
  narrationUrl = `${assets.baseUrl}/${reserved.key}`;
  console.info(`voice:    ${spoken.audio.length} bytes of ${spoken.contentType}`);
}

const started = Date.now();
const { durationSeconds } = await renderGeneratedPage({
  html,
  fontFaceCss,
  durationInSeconds: launchPageSeconds,
  outputPath: output.path,
  narrationUrl,
  onProgress: (progress) => {
    const percent = Math.round(progress * 100);
    if (percent % 20 === 0) process.stdout.write(`\rrender:   ${percent}%   `);
  },
});

console.info(`\nrender:   ${Math.round((Date.now() - started) / 1000)}s, ${durationSeconds}s of video`);
await landLaunchVideo({ projectId: project.id, name, output, durationSeconds });
await assets?.close();
console.info(`done:     reload the dashboard — the card should now download`);
await prisma.$disconnect();
