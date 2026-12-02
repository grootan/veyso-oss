#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { AppError, bookendContentSchema, type Action } from "@veyso/core";
import { createStorage, extractAudio, probeMedia } from "@veyso/media";
import { createProviders, describeProviders } from "@veyso/providers";
import { renderTimeline, startAssetServer } from "@veyso/renderer";
import { buildTimeline, defaultEnd, defaultHead, type BookendSpec } from "@veyso/timeline";
import { readProject, writeProject, type CliProject } from "./project-file.js";

const USAGE = `video-tool — build a video from a screen recording

Usage
  video-tool init [name]                  Write a starter head.json / end.json pair
  video-tool transcribe <input.mp4>       Ingest a recording and transcribe it
  video-tool generate-script <project>    Rewrite the transcript as narration
  video-tool generate-voice <project>     Synthesise narration audio
  video-tool detect-actions <project>     Find the moments worth focusing on
  video-tool build-timeline <project>     Assemble the timeline
  video-tool render <project>             Render the timeline to a video file
  video-tool run <input.mp4>              Do all of the above, in order

Options
  --head <file.json>     HEAD configuration
  --end <file.json>      END configuration
  --voice <id>           Voice id to narrate with
  --output <file.mp4>    Where to write the finished video
  --project <file.json>  Project state file (default: <input>.project.json)
  --no-head / --no-end   Skip that section

Providers come from the environment. With no API keys set, deterministic mock
providers run instead, so the whole flow works offline.
`;

interface Options {
  head?: string;
  end?: string;
  voice?: string;
  output?: string;
  project?: string;
  noHead: boolean;
  noEnd: boolean;
}

function parseArgs(argv: string[]): { command: string; input?: string; options: Options } {
  const positional: string[] = [];
  const options: Options = { noHead: false, noEnd: false };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--no-head") options.noHead = true;
    else if (arg === "--no-end") options.noEnd = true;
    else if (arg.startsWith("--")) {
      const key = arg.slice(2) as keyof Options;
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new AppError(`Missing value for ${arg}`, 400, "bad_usage");
      index += 1;
      if (key === "head" || key === "end" || key === "voice" || key === "output" || key === "project") {
        options[key] = value;
      } else {
        throw new AppError(`Unknown option ${arg}`, 400, "bad_usage");
      }
    } else {
      positional.push(arg);
    }
  }

  return { command: positional[0] ?? "--help", input: positional[1], options };
}

const log = (message: string) => process.stdout.write(`${message}\n`);
const step = (message: string) => process.stdout.write(`  ${message}\n`);

const projectPathFor = (input: string, options: Options) =>
  options.project ?? `${resolve(input).replace(/\.[^.]+$/, "")}.project.json`;

async function loadBookend(
  path: string | undefined,
  fallback: BookendSpec | undefined,
): Promise<BookendSpec | undefined> {
  if (!path) return fallback;
  const raw = JSON.parse(await readFile(resolve(path), "utf8")) as Record<string, unknown>;
  return {
    enabled: raw.enabled !== false,
    duration: typeof raw.duration === "number" ? raw.duration : 4,
    // The content union is validated: a hand-written JSON file is untrusted input.
    content: bookendContentSchema.parse(
      raw.content ?? { kind: "card", title: String(raw.title ?? ""), align: "center" },
    ),
    script: typeof raw.script === "string" ? raw.script : "",
  };
}

/**
 * Builds the providers and says which ones are real.
 *
 * The CLI reads its configuration from the environment, not from the settings
 * page: it has no database dependency and works on a JSON project file, which
 * is what lets it run somewhere the server does not. Keys therefore have to be
 * exported into the shell, and the web app's saved settings do not reach here.
 *
 * The warning is the point. Without a key the factory falls back to mocks and
 * the run still succeeds — producing a project with a placeholder transcript
 * and silent narration that looks like a real result until someone plays it.
 */
function providersWithNotice() {
  const bundle = createProviders();
  const mocked = Object.entries(describeProviders(bundle))
    .filter(([, name]) => name === "mock")
    .map(([slot]) => slot);

  if (mocked.length > 0) {
    console.warn(
      `! using mock ${mocked.join(", ")} — no key in the environment. ` +
        `The CLI does not read the settings page; export OPENAI_API_KEY / ELEVENLABS_API_KEY to use the real thing.`,
    );
  }
  return bundle;
}

// -- Commands ---------------------------------------------------------------

async function transcribe(input: string, options: Options): Promise<CliProject> {
  const storage = createStorage();
  const providers = providersWithNotice();

  step("ingesting recording");
  const uploaded = await storage.upload({ filename: basename(input), source: resolve(input), prefix: "source" });
  const sourcePath = await storage.resolvePath(uploaded.key);
  const metadata = await probeMedia(sourcePath);

  if (metadata.durationSeconds <= 0) throw new AppError("That file has no playable video stream", 400, "bad_input");

  const project: CliProject = {
    version: 1,
    name: basename(input).replace(/\.[^.]+$/, ""),
    source: {
      key: uploaded.key,
      durationSeconds: metadata.durationSeconds,
      width: metadata.width,
      height: metadata.height,
      hasAudio: metadata.hasAudio,
    },
    actions: [],
    voice: [],
  };

  if (metadata.hasAudio) {
    step("extracting audio");
    const audio = await storage.reserve("audio.mp3", "audio");
    await extractAudio(sourcePath, audio.path);
    await audio.commit();
    project.source.audioKey = audio.key;

    step(`transcribing (${providers.transcription.name})`);
    project.transcript = await providers.transcription.transcribe({ audioPath: audio.path });
    step(`  ${project.transcript.segments.length} segments`);
  } else {
    step("no audio track — skipping transcription");
  }

  const path = projectPathFor(input, options);
  await writeProject(path, project);
  log(`✓ ${path}`);
  return project;
}

async function generateScript(project: CliProject): Promise<CliProject> {
  const providers = providersWithNotice();
  if (!project.transcript || project.transcript.segments.length === 0) {
    step("no transcript — skipping script generation");
    return project;
  }

  step(`writing narration (${providers.script.name})`);
  const generated = await providers.script.generateScript({
    projectName: project.name,
    transcript: { text: project.transcript.text, segments: project.transcript.segments },
    tone: project.tone,
    audience: project.audience,
  });

  step(`  ${generated.scenes.length} scenes`);
  return { ...project, scenes: generated.scenes };
}

async function detectActions(project: CliProject): Promise<CliProject> {
  const storage = createStorage();
  const providers = providersWithNotice();

  step(`detecting actions (${providers.vision.name})`);
  const actions: Action[] = await providers.vision.analyzeVideo({
    videoPath: await storage.resolvePath(project.source.key),
    durationSeconds: project.source.durationSeconds,
    width: project.source.width ?? 1920,
    height: project.source.height ?? 1080,
  });

  step(`  ${actions.length} actions`);
  return { ...project, actions };
}

async function generateVoice(project: CliProject, options: Options): Promise<CliProject> {
  const storage = createStorage();
  const providers = providersWithNotice();
  const voiceId = options.voice ?? process.env.ELEVENLABS_VOICE_ID ?? "default";

  if (!project.scenes || project.scenes.length === 0) {
    step("no script — skipping voice");
    return project;
  }

  step(`synthesising voice (${providers.voice.name})`);
  const voice: CliProject["voice"] = [];

  for (const scene of project.scenes) {
    const generated = await providers.voice.generateSpeech({ text: scene.script, voiceId });
    const uploaded = await storage.upload({
      filename: `voice-${scene.id}.${generated.extension}`,
      source: generated.audio,
      contentType: generated.contentType,
      prefix: "voice",
    });
    const metadata = await probeMedia(await storage.resolvePath(uploaded.key));
    voice.push({ sceneId: scene.id, assetKey: uploaded.key, duration: metadata.durationSeconds });
  }

  step(`  ${voice.length} clips`);
  return { ...project, voice };
}

async function assemble(project: CliProject, options: Options): Promise<CliProject> {
  step("building timeline");

  const head = options.noHead ? undefined : await loadBookend(options.head, defaultHead(project.name));
  const end = options.noEnd ? undefined : await loadBookend(options.end, defaultEnd());

  const { timeline, warnings } = buildTimeline({
    projectName: project.name,
    body: {
      assetKey: project.source.key,
      duration: project.source.durationSeconds,
      audioAssetKey: project.source.audioKey,
    },
    scenes: project.scenes ?? [],
    voiceClips: project.voice,
    actions: project.actions,
    captions: { enabled: true, segments: project.transcript?.segments ?? [] },
    head,
    end,
    transitions: { headToBody: { type: "zoom", duration: 0.6 }, bodyToEnd: { type: "fade", duration: 0.8 } },
  });

  for (const warning of warnings) step(`  note: ${warning}`);
  step(`  ${timeline.sections.body.focus.length} focus effects · ${timeline.captions.cues.length} captions`);

  return { ...project, timeline };
}

async function render(project: CliProject, options: Options): Promise<string> {
  if (!project.timeline) throw new AppError("Build a timeline before rendering", 400, "not_ready");

  const storage = createStorage();
  const outputPath = resolve(options.output ?? `./outputs/${project.name}.mp4`);
  const assets = await startAssetServer(storage);

  try {
    step("rendering (this takes a while)");
    let lastReported = -1;
    await renderTimeline({
      timeline: project.timeline,
      outputPath,
      assetBaseUrl: assets.baseUrl,
      onProgress: (progress) => {
        const percent = Math.floor(progress * 100);
        // Only redraw every 5% so piping the output stays readable.
        if (percent >= lastReported + 5) {
          lastReported = percent;
          process.stdout.write(`\r  ${percent}%   `);
        }
      },
    });
    process.stdout.write("\r  100%  \n");
    return outputPath;
  } finally {
    await assets.close();
  }
}

async function init(name: string | undefined): Promise<void> {
  const title = name ?? "My product";
  const { writeFile } = await import("node:fs/promises");

  await writeFile(
    "head.json",
    `${JSON.stringify({ enabled: true, duration: 4, content: { kind: "card", title, subtitle: "A quick walkthrough", align: "center" }, script: "" }, null, 2)}\n`,
  );
  await writeFile(
    "end.json",
    `${JSON.stringify({ enabled: true, duration: 5, content: { kind: "card", title: "Thanks for watching", align: "center" }, script: "" }, null, 2)}\n`,
  );
  log("✓ head.json\n✓ end.json");
}

// -- Entry point ------------------------------------------------------------

async function main(): Promise<void> {
  const { command, input, options } = parseArgs(process.argv.slice(2));

  const needsProjectFile = ["generate-script", "generate-voice", "detect-actions", "build-timeline", "render"].includes(
    command,
  );

  if (command === "--help" || command === "help") {
    process.stdout.write(USAGE);
    return;
  }

  if (command === "init") {
    await init(input);
    return;
  }

  if (!input) throw new AppError(`${command} needs a file argument. Run video-tool --help.`, 400, "bad_usage");

  if (command === "transcribe") {
    await transcribe(input, options);
    return;
  }

  if (needsProjectFile) {
    const path = resolve(input);
    let project = await readProject(path);

    if (command === "generate-script") project = await generateScript(project);
    else if (command === "detect-actions") project = await detectActions(project);
    else if (command === "generate-voice") project = await generateVoice(project, options);
    else if (command === "build-timeline") project = await assemble(project, options);
    else if (command === "render") {
      const output = await render(project, options);
      log(`✓ ${output}`);
      return;
    }

    await writeProject(path, project);
    log(`✓ ${path}`);
    return;
  }

  if (command === "run") {
    log(`video-tool run ${input}`);
    let project = await transcribe(input, options);
    project = await generateScript(project);
    project = await detectActions(project);
    project = await generateVoice(project, options);
    project = await assemble(project, options);
    await writeProject(projectPathFor(input, options), project);

    const output = await render(project, options);
    log(`\n✓ ${output}`);
    return;
  }

  throw new AppError(`Unknown command "${command}". Run video-tool --help.`, 400, "bad_usage");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`\nerror: ${message}\n`);
  process.exitCode = 1;
});
