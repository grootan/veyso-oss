/**
 * Runs auto-cut's question on one recording two ways — OpenAI's Decisions API
 * and the cut provider the worker uses today — and writes a report comparing
 * them that a person can check by eye.
 *
 * The same steps the worker takes, without a database: transcribe, find the
 * stretches with nothing said, describe the screen when Gemini is configured,
 * then put the same stretches and the same evidence to both. Every stretch is
 * reported with both verdicts, Decisions' probability and a frame from its
 * middle, cut or not — the ones just under the line are what say whether the
 * line is in the right place, and the ones the two disagree on are what say
 * whether switching changes anything.
 *
 *   scripts/try-decisions-cuts.sh recording.mp4 [--out dir] [--threshold 0.5] [--no-vision] [--frames]
 *
 * `--frames` adds the worker's frame-based method as a third one, run with the
 * worker's own shared code.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  estimateCostUsd,
  hasUsableSpeech,
  type AnalysedScene,
  type ChosenCut,
  type CutCandidate,
  type CutInput,
  type FrameJudgement,
  type TranscriptSegment,
} from "@veyso/core";
import {
  detectSceneChanges,
  extractAudio,
  extractFramesPerSecond,
  extractKeyframes,
  extractThumbnail,
  probeMedia,
} from "@veyso/media";
import {
  DecisionsCutProvider,
  DecisionsFrameJudge,
  GeminiVideoAnalysisProvider,
  OpenAITranscriptionProvider,
  createProviders,
  judgeRecording,
} from "@veyso/providers";
import {
  findCutCandidates,
  planCuts,
  planCutsFromCandidates,
  planFrameCuts,
  type CutPlan,
  type FrameStretch,
} from "@veyso/timeline";

/** What the endpoint charges per input token while it is in beta. Output is free. */
const DOLLARS_PER_MILLION_INPUT = 0.1;

interface Options {
  video: string;
  out: string;
  threshold?: number;
  vision: boolean;
  /** Also run the worker's frame-based method. */
  frames: boolean;
}

function parseArgs(argv: string[]): Options {
  const [video, ...rest] = argv;
  if (!video || video.startsWith("-")) {
    throw new Error("Usage: try-decisions-cuts <video> [--out dir] [--threshold 0..1] [--no-vision] [--frames]");
  }
  const options: Options = {
    video: resolve(video),
    out: resolve(`cut-report-${basename(video).replace(/\.[^.]+$/, "")}`),
    vision: true,
    frames: false,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--out") options.out = resolve(rest[++index] ?? "");
    else if (flag === "--threshold") {
      const value = Number(rest[++index]);
      if (!(value > 0 && value <= 1)) throw new Error("--threshold must be a number above 0 and at most 1");
      options.threshold = value;
    } else if (flag === "--no-vision") options.vision = false;
    else if (flag === "--frames") options.frames = true;
    else throw new Error(`Unknown option ${flag}`);
  }
  return options;
}

const step = (message: string) => console.info(`• ${message}`);
const seconds = (value: number) => `${value.toFixed(1)}s`;
const clock = (value: number) => `${Math.floor(value / 60)}:${(value % 60).toFixed(1).padStart(4, "0")}`;

/** Words either side of a stretch: what the model was shown, so the reader sees it too. */
function context(candidate: CutCandidate, segments: readonly TranscriptSegment[]) {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const before = [...sorted].reverse().find((segment) => segment.end <= candidate.start + 0.01);
  const after = sorted.find((segment) => segment.start >= candidate.end - 0.01);
  return { before: before?.text.trim() ?? "", after: after?.text.trim() ?? "" };
}

/** Markdown tables break on a pipe or a newline inside a cell. */
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || "—";

async function describeScreen(
  video: string,
  scratch: string,
  durationSeconds: number,
  segments: TranscriptSegment[],
): Promise<AnalysedScene[] | undefined> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    step("no GEMINI_API_KEY — judging from the transcript alone");
    return undefined;
  }
  try {
    step("finding scene changes and picking frames for Gemini");
    const sceneChanges = await detectSceneChanges(video, Number(process.env.VISION_SCENE_THRESHOLD ?? 0.25));
    const keyframes = await extractKeyframes(video, scratch, { durationSeconds, sceneChanges, max: 12 });
    if (keyframes.length === 0) return undefined;
    step(`describing ${keyframes.length} frames with Gemini`);
    const analysis = await new GeminiVideoAnalysisProvider(key).analyzeVisuals({
      durationSeconds,
      keyframes,
      transcript: segments.map(({ start, end, text }) => ({ start, end, text })),
    });
    return analysis.scenes;
  } catch (error) {
    // The worker carries on without it too; the report says which it was.
    step(`Gemini failed, carrying on without it: ${(error as Error).message}`);
    return undefined;
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (!openaiKey) throw new Error("Set OPENAI_API_KEY: it transcribes the recording and answers the questions.");
  if (options.threshold !== undefined) process.env.CUT_DECISION_THRESHOLD = String(options.threshold);

  const scratch = join(options.out, "work");
  const frames = join(options.out, "frames");
  await mkdir(scratch, { recursive: true });
  await mkdir(frames, { recursive: true });

  step(`reading ${basename(options.video)}`);
  const media = await probeMedia(options.video);
  const durationSeconds = media.durationSeconds;
  if (durationSeconds <= 0) throw new Error("That file has no playable video stream.");
  if (!media.hasAudio) {
    throw new Error("That recording has no audio. Veyso does not ask a model to cut a silent recording.");
  }

  step("extracting audio");
  const audioPath = join(scratch, "audio.mp3");
  await extractAudio(options.video, audioPath);

  step("transcribing with Whisper");
  const transcript = await new OpenAITranscriptionProvider(openaiKey).transcribe({ audioPath });
  const segments = transcript.segments;
  await writeFile(join(options.out, "transcript.json"), JSON.stringify(transcript, null, 2));
  step(`${segments.length} transcript segments`);

  // The worker's own guard: with no real speech every second is "silence",
  // and the step would remove the recording rather than the dead air in it.
  if (!hasUsableSpeech(segments, durationSeconds)) {
    throw new Error("Nobody really speaks in this recording, so there is no silence to cut against.");
  }

  // No recorder clicks for a raw file, so only speech protects a stretch. A
  // recording made with the extension also protects every click, and so is
  // offered fewer stretches than this.
  const candidates = findCutCandidates({
    durationSeconds,
    speech: segments.map(({ start, end }) => ({ start, end })),
  });
  step(
    `${candidates.length} stretches with nothing said, ${seconds(candidates.reduce((t, c) => t + c.duration, 0))} in all`,
  );
  if (candidates.length === 0) {
    console.info("Nothing to judge: every gap in the speech is under the 2-second minimum.");
    return;
  }

  const visualScenes = options.vision
    ? await describeScreen(options.video, scratch, durationSeconds, segments)
    : undefined;

  const evidence = { durationSeconds, candidates, transcript: { segments }, visualScenes };

  step(`asking OpenAI Decisions about ${candidates.length} stretches`);
  // Its own model, not `CUT_MODEL`: here that names the current method's
  // model, which would be a Claude id sent to OpenAI.
  const provider = new DecisionsCutProvider(openaiKey);
  const startedAt = Date.now();
  const { scores, threshold, inputTokens } = await provider.scoreCandidates(evidence);
  const latency = (Date.now() - startedAt) / 1000;
  const removeIds = scores.filter((entry) => (entry.probability ?? -1) >= threshold).map((entry) => entry.id);

  const current = await askCurrent(evidence);

  // Same arithmetic for all three, so the seconds differ only by what was chosen.
  const planFor = (ids: readonly string[]) => planCutsFromCandidates({ durationSeconds, candidates, removeIds: ids });
  const decisionsPlan = planFor(removeIds);
  const currentPlan = current.ran ? planFor(current.remove.map((entry) => entry.id)) : null;
  // What the worker falls back to when no model answers: every stretch goes.
  const timingsPlan = planCuts({ durationSeconds, speech: segments.map(({ start, end }) => ({ start, end })) });

  let frameResult: FrameResult | null = null;
  if (options.frames) {
    step("frames: one a second to OpenAI Decisions, with the worker's own code");
    // extractFramesPerSecond lists every .jpg in the directory, so it must start empty.
    const framesDir = join(scratch, "frames-1fps");
    await rm(framesDir, { recursive: true, force: true });
    const framePaths = await extractFramesPerSecond(options.video, framesDir);
    const judge = new DecisionsFrameJudge(openaiKey);
    const frameStartedAt = Date.now();
    const { judgement, inputTokens: frameTokens } = await judgeRecording({ frames: framePaths, segments, judge });
    // As the worker does: no usable speech means nobody to protect the still rule against.
    const speech = hasUsableSpeech(segments, durationSeconds) ? segments.map(({ start, end }) => ({ start, end })) : [];
    const plan = planFrameCuts({ durationSeconds, scores: judgement.seconds, speech, threshold });
    frameResult = {
      plan,
      stretches: plan.stretches,
      judgement,
      speech,
      model: judge.model,
      requests: framePaths.length,
      inputTokens: frameTokens,
      latencySeconds: (Date.now() - frameStartedAt) / 1000,
    };
    for (const [index, stretch] of plan.stretches.entries()) {
      await extractThumbnail(options.video, join(frames, `frames_${index + 1}.jpg`), (stretch.start + stretch.end) / 2);
    }
  }

  step("grabbing a frame from the middle of each stretch");
  for (const candidate of candidates) {
    await extractThumbnail(options.video, join(frames, `${candidate.id}.jpg`), (candidate.start + candidate.end) / 2);
  }

  const byId = new Map(scores.map((entry) => [entry.id, entry.probability]));
  const currentReasons = new Map(current.ran ? current.remove.map((entry) => [entry.id, entry.reason]) : []);
  const rows = candidates.map((candidate) => {
    const probability = byId.get(candidate.id) ?? null;
    const verdict = probability === null ? "keep (no answer)" : probability >= threshold ? "CUT" : "keep";
    const currentVerdict = !current.ran ? "—" : currentReasons.has(candidate.id) ? "CUT" : "keep";
    const agree = !current.ran ? "—" : (verdict === "CUT") === (currentVerdict === "CUT") ? "yes" : "**NO**";
    const screen = (visualScenes ?? [])
      .filter((scene) => scene.start < candidate.end && scene.end > candidate.start)
      .slice(0, 2)
      .map((scene) => scene.description)
      .join(" / ");
    return {
      candidate,
      probability,
      verdict,
      currentVerdict,
      currentReason: currentReasons.get(candidate.id) ?? "",
      agree,
      screen,
      ...context(candidate, segments),
    };
  });
  const disagreements = rows.filter((row) => row.agree === "**NO**").length;

  const decisionsCost = (inputTokens / 1_000_000) * DOLLARS_PER_MILLION_INPUT;
  const methodRow = (name: string, cut: number | string, plan: CutPlan | null, cost: string) =>
    plan
      ? `| ${name} | ${cut} of ${candidates.length} | ${seconds(plan.removedSeconds)} | ${seconds(plan.keptSeconds)} | ${cost} |`
      : `| ${name} | — | — | — | ${cost} |`;

  const lines = [
    `# Auto-cut comparison: ${basename(options.video)}`,
    "",
    `${clock(durationSeconds)} long. ${candidates.length} stretches with nothing said were offered to each method — ` +
      `the same stretches, the same transcript, and ${visualScenes ? `the same ${visualScenes.length} Gemini screen descriptions` : "no screen descriptions"}.`,
    "",
    "| Method | Cut | Removed | Left | Call |",
    "|---|---|---|---|---|",
    methodRow(
      `**Decisions** (${provider.model}, cut at ${Math.round(threshold * 100)}%)`,
      removeIds.length,
      decisionsPlan,
      `${latency.toFixed(1)}s, ${inputTokens || "?"} tokens, ~$${decisionsCost.toFixed(5)}`,
    ),
    methodRow(
      `**Current** (${current.label})`,
      current.ran ? current.remove.length : "—",
      currentPlan,
      current.ran
        ? `${current.latency.toFixed(1)}s, ${current.tokens} tokens, ~$${current.cost.toFixed(5)}`
        : current.note,
    ),
    methodRow("Timings only (no model)", candidates.length, timingsPlan, "free"),
    ...(frameResult
      ? [
          `| **Frames** (${frameResult.model}, cut at ${Math.round(threshold * 100)}%) | ` +
            `${frameResult.stretches.length} stretches | ${seconds(frameResult.plan.removedSeconds)} | ` +
            `${seconds(frameResult.plan.keptSeconds)} | ` +
            `${frameResult.latencySeconds.toFixed(1)}s, ${frameResult.requests} frames, ${frameResult.inputTokens} tokens, ` +
            `~$${((frameResult.inputTokens / 1_000_000) * DOLLARS_PER_MILLION_INPUT).toFixed(4)} |`,
        ]
      : []),
    "",
    current.ran
      ? `**The two models disagree on ${disagreements} of ${candidates.length} stretches.** ` +
        "Check those rows' frames first: that is where switching would change the video."
      : `Current method did not run: ${current.note}`,
    "",
    "Mark **Right?** with which one got it right (Decisions, Current, both, neither) as you check each frame.",
    "",
    "| Stretch | Time | Length | Decisions | Current | Agree? | Current's reason | Said before | Said after | On screen | Frame | Right? |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (row) =>
        `| ${row.candidate.id} | ${clock(row.candidate.start)}–${clock(row.candidate.end)} | ${seconds(row.candidate.duration)} | ` +
        `**${row.verdict}** ${row.probability === null ? "" : `(${Math.round(row.probability * 100)}%)`} | ` +
        `**${row.currentVerdict}** | ${row.agree} | ${cell(row.currentReason)} | ` +
        `${cell(row.before)} | ${cell(row.after)} | ${cell(row.screen)} | ` +
        `<img src="frames/${row.candidate.id}.jpg" width="220"> | |`,
    ),
    "",
    ...(frameResult ? frameSection(frameResult, rows, durationSeconds, threshold) : []),
  ];
  await writeFile(join(options.out, "report.md"), lines.join("\n"));
  await writeFile(
    join(options.out, "decisions.json"),
    JSON.stringify(
      {
        durationSeconds,
        candidates,
        visualScenes,
        decisions: { model: provider.model, threshold, inputTokens, latencySeconds: latency, scores, removeIds },
        frames: frameResult
          ? {
              model: frameResult.model,
              threshold,
              stretches: frameResult.stretches,
              seconds: frameResult.judgement.seconds,
              inputTokens: frameResult.inputTokens,
              requests: frameResult.requests,
              latencySeconds: frameResult.latencySeconds,
            }
          : undefined,
        current: current.ran
          ? { label: current.label, latencySeconds: current.latency, tokens: current.tokens, remove: current.remove }
          : { label: current.label, skipped: current.note },
      },
      null,
      2,
    ),
  );

  console.info("");
  console.table(
    rows.map((row) => ({
      stretch: row.candidate.id,
      time: `${clock(row.candidate.start)}–${clock(row.candidate.end)}`,
      length: seconds(row.candidate.duration),
      decisions: `${row.verdict}${row.probability === null ? "" : ` (${Math.round(row.probability * 100)}%)`}`,
      current: row.currentVerdict,
      agree: row.agree.replace(/\*/g, ""),
    })),
  );
  console.info(
    `\nDecisions: cut ${removeIds.length}, removed ${seconds(decisionsPlan.removedSeconds)} in ${latency.toFixed(1)}s.`,
  );
  if (current.ran) {
    console.info(
      `Current (${current.label}): cut ${current.remove.length}, removed ${seconds(currentPlan?.removedSeconds ?? 0)} in ${current.latency.toFixed(1)}s.`,
    );
    console.info(`Disagree on ${disagreements} of ${candidates.length}.`);
  } else {
    console.info(`Current: not run — ${current.note}`);
  }
  if (frameResult) {
    console.info(
      `Frames: ${frameResult.stretches.length} stretches, removed ${seconds(frameResult.plan.removedSeconds)} ` +
        `(${frameResult.requests} frames, ${frameResult.latencySeconds.toFixed(1)}s).`,
    );
    console.table(
      frameResult.stretches.map((stretch, index) => ({
        stretch: `frames_${index + 1}`,
        time: `${clock(stretch.start)}–${clock(stretch.end)}`,
        length: seconds(stretch.duration),
        reason: reasonLabel(stretch),
        confidence: `${Math.round(stretch.confidence * 100)}%`,
        "transcript gaps": overlappingGaps(stretch, rows).join(" ") || "—",
      })),
    );
  }
  console.info(`Report: ${join(options.out, "report.md")}`);
}

interface FrameResult {
  plan: CutPlan & { stretches: FrameStretch[] };
  stretches: FrameStretch[];
  judgement: FrameJudgement;
  /** The speech the plan was given: empty when the recording has no usable speech. */
  speech: { start: number; end: number }[];
  model: string;
  requests: number;
  inputTokens: number;
  latencySeconds: number;
}

const reasonLabel = (stretch: FrameStretch) => (stretch.reason === "waiting" ? "Waiting" : "Still");

type GapRow = { candidate: CutCandidate; verdict: string; currentVerdict: string };

/** Transcript gaps a frame stretch overlaps, with what each transcript method decided about them. */
function overlappingGaps(stretch: FrameStretch, rows: readonly GapRow[]): string[] {
  return rows
    .filter((row) => row.candidate.start < stretch.end && row.candidate.end > stretch.start)
    .map((row) => `${row.candidate.id} (D:${row.verdict.split(" ")[0]}, C:${row.currentVerdict})`);
}

/**
 * The frame-based method's part of the report: its stretches, and a strip of
 * every second so the whole recording can be read at a glance.
 */
function frameSection(
  result: FrameResult,
  rows: readonly GapRow[],
  durationSeconds: number,
  threshold: number,
): string[] {
  const talking = (at: number) => result.speech.some((range) => range.start < at + 1 && range.end > at - 1);
  const scores = result.judgement.seconds;
  const strip: string[] = [];
  for (let minute = 0; minute * 60 < scores.length; minute += 1) {
    const slice = scores.slice(minute * 60, minute * 60 + 60);
    const screen = slice
      .map((second) =>
        (second.waiting ?? 0) >= threshold ? "W" : (second.still ?? 0) >= threshold && !talking(second.at) ? "S" : "·",
      )
      .join("");
    const speech = slice.map((second) => (talking(second.at) ? "~" : " ")).join("");
    strip.push(`${String(minute).padStart(2, " ")}:00 screen ${screen}`, `      speech ${speech}`);
  }

  const cutByFrames = (row: GapRow) =>
    result.stretches.some((stretch) => stretch.start < row.candidate.end && stretch.end > row.candidate.start);

  return [
    "## Frames",
    "",
    "One frame a second, sent to Decisions with two questions: is something loading or working (**waiting**), " +
      "and is the screen standing still (**still**). A second is dead when it is waiting, or still with nobody talking. " +
      "Dead seconds next to each other become a stretch; short ones are left alone. This is the worker's own code.",
    "",
    `Removes ${seconds(result.plan.removedSeconds)} of ${seconds(durationSeconds)}.`,
    "",
    "| Stretch | Time | Length | Reason | Confidence | Transcript gaps it covers (D = Decisions, C = Current) | Frame | Right? |",
    "|---|---|---|---|---|---|---|---|",
    ...result.stretches.map(
      (stretch, index) =>
        `| frames_${index + 1} | ${clock(stretch.start)}–${clock(stretch.end)} | ${seconds(stretch.duration)} | ` +
        `${reasonLabel(stretch)} | ${Math.round(stretch.confidence * 100)}% | ` +
        `${overlappingGaps(stretch, rows).join(", ") || "— (not a transcript gap)"} | ` +
        `<img src="frames/frames_${index + 1}.jpg" width="220"> | |`,
    ),
    "",
    "Transcript gaps the frames left alone: " +
      (rows
        .filter((row) => !cutByFrames(row))
        .map((row) => `${row.candidate.id} (D:${row.verdict.split(" ")[0]}, C:${row.currentVerdict})`)
        .join(", ") || "none"),
    "",
    "Every second, a minute to a line. **W** waiting, **S** still with nobody talking, **·** neither; **~** someone talking.",
    "",
    "```",
    ...strip,
    "```",
    "",
  ];
}

type CurrentResult =
  | { ran: true; label: string; remove: ChosenCut[]; latency: number; tokens: number; cost: number }
  | { ran: false; label: string; note: string };

/**
 * The cut choice as the worker makes it today, from the same environment.
 *
 * Built by `createProviders`, which is what the worker calls, so whatever
 * `CUT_PROVIDER`, `CUT_MODEL` and `ANTHROPIC_MODEL` select there is what runs
 * here. Not retried and not caught into a fallback: a failure is reported as
 * one, because the timings-only row already shows what the fallback does.
 */
async function askCurrent(evidence: CutInput): Promise<CurrentResult> {
  let provider: ReturnType<typeof createProviders>["cut"];
  try {
    provider = createProviders({}).cut;
  } catch (error) {
    return { ran: false, label: "misconfigured", note: (error as Error).message };
  }
  const label = provider.name;
  if (provider.name === "openai-decisions") {
    return { ran: false, label, note: "CUT_PROVIDER is already decisions, so there is nothing else to compare" };
  }
  if (provider.name === "mock" || !provider.planCuts) {
    return { ran: false, label, note: `${provider.name} cannot choose cuts — set ANTHROPIC_API_KEY or CUT_PROVIDER` };
  }

  step(`asking the current method (${provider.name}) about the same ${evidence.candidates.length} stretches`);
  const startedAt = Date.now();
  try {
    const result = await provider.planCuts(evidence);
    const latency = (Date.now() - startedAt) / 1000;
    const usage = result.usage;
    const tokens = (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
    const cost = estimateCostUsd({
      provider: provider.name === "anthropic" ? "anthropic" : provider.name === "openrouter" ? "openrouter" : "openai",
      kind: "script",
      quantity: tokens,
      unit: "tokens",
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
    });
    // Only ids that were offered, as the worker does.
    const offered = new Set(evidence.candidates.map((candidate) => candidate.id));
    return {
      ran: true,
      label: `${provider.name}${usage?.model ? `, ${usage.model}` : ""}`,
      remove: result.remove.filter((entry) => offered.has(entry.id)),
      latency,
      tokens,
      cost,
    };
  } catch (error) {
    return { ran: false, label, note: `it failed: ${(error as Error).message}` };
  }
}

main().catch((error: unknown) => {
  console.error(`\n✗ ${(error as Error).message}`);
  process.exitCode = 1;
});
