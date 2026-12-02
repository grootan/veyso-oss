import { rm } from "node:fs/promises";
import { renderTimelineStill, startAssetServer } from "@veyso/renderer";
import {
  AppError,
  NotFoundError,
  ProviderError,
  defaultPreviewQuality,
  downloadFilename,
  edlFromLegacyScenes,
  hasUsableSpeech,
  limits,
  previewTiers,
  readFrameJudgement,
  safeValidateTimeline,
  shownScenes,
  snapFps,
  speechReport,
  timelineDuration,
  videoAnalysisSchema,
  estimatedNarrationSeconds,
  wordCount,
  type EditorInput,
  type Edl,
  type PipelineStep,
  type Timeline,
  type TimelineSnapshotStats,
  type UsageOperation,
  type VideoAnalysisResult,
  type AnalysedScene,
  type ChosenWindow,
} from "@veyso/core";
import { Prisma, jobQueue, prisma, readBrandKit, resolveProviderSettings, type Job } from "@veyso/database";
import {
  buildFilmstrip,
  createStorage,
  detectSceneChanges,
  extractAudio,
  extractFramesPerSecond,
  extractKeyframes,
  extractThumbnail,
  measurePeakFps,
  probeMedia,
  probeSource,
  tempDir,
  transcodeProxy,
  transcodeToMp4,
} from "@veyso/media";
import {
  DecisionsFrameJudge,
  FrameJudgingError,
  createProviders,
  createRegistry,
  judgeRecording,
  type ProviderBundle,
} from "@veyso/providers";
import {
  chooseCutSource,
  cutPlanToStore,
  frameThreshold,
  originalVoiceOn,
  readAutoCutPayload,
  readCutSourceSetting,
  splitByCut,
  type CutSource,
  type NoCutPlan,
} from "./cut-source.js";
import { assembleTimeline, attachBookendVoice, readCutPlan } from "./assemble.js";
import {
  findCutCandidates,
  planCuts,
  planCutsFromCandidates,
  type CutCandidate,
  clampNarrationWindow,
  narrationWindowCandidates,
  keepsForWindows,
  outsideStretches,
  planFrameCuts,
  type CutPlan,
  type FrameStretch,
  type NarratedScene,
  type WindowCandidate,
} from "@veyso/timeline";
import {
  recordUsage,
  saveActions,
  saveScript,
  saveTimeline,
  saveTranscript,
  synthesiseBookendVoice,
  synthesiseVoice,
} from "./persist.js";
import { runStep } from "./steps.js";
import { withRetry } from "./retry.js";

/**
 * Records a step's progress, and answers whether the job is still wanted.
 *
 * `false` means somebody cancelled it. Only the render acts on that today — it
 * is the only step long enough for the answer to arrive while there is still
 * work left to abandon — but every step gets the same signal, so the next long
 * one does not have to invent its own.
 */
export type ReportProgress = (step: PipelineStep, progress: number) => Promise<boolean>;

/**
 * The narrator to use when nothing more specific was asked for.
 *
 * Takes the resolved settings rather than reading the environment, because the
 * default voice can now be chosen on the settings page and stored — reaching
 * for `process.env` here would quietly ignore that and keep using whatever the
 * server was started with.
 *
 * Undefined when none is chosen, rather than the string "default" it used to
 * substitute. That was not a real ElevenLabs voice id: it passed the format
 * check and 404'd partway through synthesis, a long way from the setting that
 * caused it. The provider now refuses up front and names the remedy.
 */
const defaultVoiceId = (settings: { elevenLabsVoiceId?: string }) => settings.elevenLabsVoiceId?.trim() || undefined;

/**
 * The full first-draft pipeline: recording in, reviewable timeline out.
 *
 * Each step reports progress against the real state of the job so the
 * processing screen shows what is actually happening rather than an animation.
 * Every step is idempotent — a retried job re-runs from the beginning and
 * overwrites its own output rather than duplicating it.
 */
/** Returns a note when the draft finished but something degraded on the way. */
export async function runProcessPipeline(job: Job, report: ReportProgress): Promise<string | null> {
  const storage = createStorage();
  const settings = await resolveProviderSettings(job.projectId);
  const providers = createProviders(settings);
  const scratch = await tempDir();
  let openable: Promise<void> = Promise.resolve();

  try {
    const project = await prisma.project.findUnique({
      where: { id: job.projectId },
      include: { assets: { where: { kind: "source" }, orderBy: { createdAt: "desc" }, take: 1 } },
    });
    if (!project) throw new NotFoundError("Project");

    const source = project.assets[0];
    if (!source) throw new NotFoundError("Source recording");

    /**
     * Whether the models run at all.
     *
     * Off, the upload produces a video you can watch immediately: a title card,
     * the footage, an end card, and the recording's own sound at full volume —
     * all of which `assembleTimeline` already builds when no narration exists.
     * The transcript, the cut and the script then belong to AI Rewrite, which
     * is where someone asks for them on purpose.
     *
     * Absent means true, so a job queued before this existed still narrates.
     */
    const narrate = ((job.payload ?? {}) as { narrate?: boolean }).narrate !== false;

    await prisma.project.update({ where: { id: project.id }, data: { status: "processing" } });
    await report("uploaded", 0.02);

    const sourcePath = await storage.resolvePath(source.key);
    // An empty or damaged upload fails here with a sentence the customer can act on.
    const metadata = await probeSource(sourcePath);
    if (metadata.durationSeconds > limits.maxVideoDurationSeconds) {
      throw new ProviderError(
        `Recording is ${Math.round(metadata.durationSeconds)}s, which exceeds the ${limits.maxVideoDurationSeconds}s limit`,
      );
    }

    // The peak, not the header's average. A screen recorder emits a frame only
    // when the picture changes, so the average is dragged down by every second
    // spent on a static page and badly understates what the moments that matter
    // — typing, dragging, scrolling — actually contain.
    const peakFps = await measurePeakFps(sourcePath).catch(() => metadata.fps ?? 0);

    await prisma.videoAsset.update({
      where: { id: source.id },
      data: {
        durationSeconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        fps: peakFps || metadata.fps,
      },
    });

    // Recorded here rather than beside `report("uploaded")`, because until the
    // probe above has run the asset row holds nothing but a filename and a byte
    // count — everything worth knowing about what arrived would be zero.
    await runStep(job, "uploaded", async () => ({
      value: null,
      summary: {
        filename: source.filename,
        bytes: Number(source.sizeBytes),
        durationSeconds: metadata.durationSeconds,
        width: metadata.width ?? 0,
        height: metadata.height ?? 0,
        fps: peakFps || metadata.fps || 0,
      },
    }));

    // A thumbnail early on gives the dashboard something to show while the rest runs.
    await captureThumbnail(project.id, sourcePath, storage, metadata.durationSeconds);
    await buildProxy(project.id, sourcePath, storage, snapFps(peakFps));
    // Beside the provider calls rather than before them: it is minutes of
    // ffmpeg on a long recording, and nothing in the draft waits for it.
    openable = buildOpenableCopy(project.id, project.name, source, sourcePath, storage);

    // 1. Audio ---------------------------------------------------------------
    let transcriptSegments: { id: string; start: number; end: number; text: string }[] = [];
    if (metadata.hasAudio) {
      // The ffmpeg pass is inside the wrapper on purpose: it is the work this
      // step names, so it is what the recorded duration should measure and what
      // a failure should be attributed to.
      const { audio, meta: audioMeta } = await runStep(job, "audio-extracted", async () => {
        const track = await storage.reserve(`${source.filename}.mp3`, "audio");
        await extractAudio(sourcePath, track.path);
        const meta = await probeMedia(track.path);
        // Publishes it. On local storage the file is already where it belongs
        // and this only measures it; on object storage it is the upload, and
        // the row below would name a key holding nothing without it.
        const stored = await track.commit();

        await prisma.videoAsset.deleteMany({ where: { projectId: project.id, kind: "audio" } });
        await prisma.videoAsset.create({
          data: {
            projectId: project.id,
            key: track.key,
            filename: `${source.filename}.mp3`,
            mimeType: "audio/mpeg",
            sizeBytes: BigInt(stored.sizeBytes),
            durationSeconds: meta.durationSeconds,
            kind: "audio",
          },
        });

        return {
          value: { audio: track, meta },
          summary: { durationSeconds: meta.durationSeconds ?? 0, key: track.key },
        };
      });
      await report("audio-extracted", 0.15);

      // 2. Transcript --------------------------------------------------------
      //
      // Only the transcript follows `narrate`. Extracting the audio above does
      // not: it is an ffmpeg pass, and it is what puts the recording's own
      // sound on the timeline — without it an un-narrated upload is a silent
      // video, which is never what anyone meant.
      transcriptSegments = narrate
        ? await runStep(job, "transcribed", async () => {
            const transcript = await providers.transcription.transcribe({ audioPath: audio.path });
            await recordUsage(project.id, {
              provider: "openai",
              kind: "transcription",
              operation: "transcription",
              jobId: job.id,
              model: providers.transcription.name,
              quantity: (audioMeta.durationSeconds ?? 0) / 60,
              unit: "minutes",
            });
            const saved = await saveTranscript(project.id, transcript);
            return {
              value: saved.segments,
              summary: {
                provider: transcript.provider,
                language: transcript.language ?? null,
                segments: saved.segments.length,
                words: saved.segments.reduce((total, segment) => total + wordCount(segment.text), 0),
              },
              snapshot: {
                segments: saved.segments.map((segment) => ({
                  index: segment.index,
                  start: segment.start,
                  end: segment.end,
                  text: segment.text,
                })),
              },
            };
          })
        : await runStep(job, "transcribed", async () => ({ value: [], skipped: true }));
      await report("transcribed", 0.35);
    } else {
      // A silent screen recording is a normal thing to upload; the pipeline just
      // skips straight to action detection and leaves narration to the user.
      await runStep(job, "audio-extracted", async () => ({ value: null, skipped: true }));
      await runStep(job, "transcribed", async () => ({ value: null, skipped: true }));
      await report("audio-extracted", 0.15);
      await report("transcribed", 0.35);
    }

    let scriptNote: string | null = null;

    // 3. Visual analysis -----------------------------------------------------
    // Between the transcript and the cut on purpose: it wants the words for
    // context, and both the cut and the script want its descriptions. Skipped
    // entirely when no visual provider is configured, which is the default, and
    // when nothing downstream will read it.
    const analysis = !narrate
      ? null
      : await runStep(job, "visuals-analysed", async () => {
          const outcome = await analyseVisuals(
            project.id,
            job.id,
            sourcePath,
            metadata.durationSeconds,
            transcriptSegments.map((segment) => ({ start: segment.start, end: segment.end, text: segment.text })),
            settings,
          );
          const described = outcome.kind === "analysed" || outcome.kind === "cached" ? outcome.result : null;

          return {
            value: described,
            // A run that tried and failed is not a run that did nothing, and the
            // difference is the whole reason to keep this history. Only the three
            // outcomes that genuinely performed no work are `skipped`.
            skipped: outcome.kind !== "analysed",
            error: outcome.kind === "failed" ? outcome.message : undefined,
            summary: {
              outcome: outcome.kind,
              model: described?.model ?? null,
              scenes: described?.scenes.length ?? 0,
            },
            // What the model actually said about the recording. The most expensive
            // call in the pipeline was the only one whose answer the history never
            // kept — the project row holds the current one, but nothing showed what
            // a given run described, or how a re-run differed.
            snapshot: described ? { scenes: described.scenes } : undefined,
          };
        });

    // 3b. Frames -------------------------------------------------------------
    //
    // What the screen shows, one second at a time, for cuts that can see a wait
    // somebody talked over. Only where frame cuts could be used, and only once:
    // the scores are saved, and re-cutting reads them.
    if (narrate) {
      await judgeFrames(job, project.id, sourcePath, transcriptSegments, metadata.durationSeconds, settings, report);
    }

    // 4. Cut ------------------------------------------------------------------
    //
    // Before the script, deliberately. Written the other way round it had to be
    // thrown away and rewritten the moment a cut landed — hand edits included —
    // and the narration in between described footage that was about to go.
    //
    // Cutting is silence-detection, so it needs speech to define silence
    // against. With none, every second of the recording is a candidate and the
    // step removes almost the whole video — which is exactly what it did.
    if (narrate) {
      // The speech guard is inside planAndStoreCuts, so the button and the
      // pipeline cannot answer this differently.
      await planAndStoreCuts(job, project.id, metadata.durationSeconds, transcriptSegments, analysis?.scenes);
      await report("script-generated", 0.45);
    } else {
      await runStep(job, "cut-planned", async () => ({ value: null, skipped: true }));
    }

    // 5. Script --------------------------------------------------------------
    const transcript = await prisma.transcript.findUnique({
      where: { projectId: project.id },
      include: { segments: { orderBy: { index: "asc" } } },
    });

    // Either source will do. Speech is the better one when it exists, but a
    // recording nobody spoke over is still a recording of something happening,
    // and the analysis has already written down what — it was simply never
    // offered to the writer.
    // Not a row count. A transcriber handed a silent screen recording returns
    // confident nonsense, and eleven segments of hallucinated Chinese used to be
    // enough to call a 6:33 recording "spoken" — which chose the rewrite prompt
    // over the one written for silent footage, and let the cut treat 383 of 393
    // seconds as removable.
    const speech = speechReport(transcript?.segments ?? [], metadata.durationSeconds);
    const spoken = speech.verdict === "spoken";
    const describable = (analysis?.scenes.length ?? 0) > 0;
    if (!spoken && (transcript?.segments.length ?? 0) > 0) {
      console.info(
        `[pipeline] ${project.id} transcript ignored: ${speech.spokenSeconds}s of speech across ` +
          `${metadata.durationSeconds.toFixed(1)}s (${(speech.coverage * 100).toFixed(1)}%), ` +
          `${(speech.repeatedFraction * 100).toFixed(0)}% repeated lines — treating as silent`,
      );
    }

    if (spoken || describable) {
      // A frame cut may have removed stretches the presenter talked over. Those
      // lines go to the writer as background; any other cut keeps today's
      // behaviour of passing every spoken segment.
      const storedCut = (await prisma.project.findUnique({ where: { id: project.id }, select: { cutPlan: true } }))
        ?.cutPlan as { keeps?: { start: number; end: number }[]; decidedBy?: string } | null;
      const allSpoken = spoken ? (transcript?.segments ?? []) : [];
      const { kept: keptSpoken, removed: removedSpoken } =
        storedCut?.decidedBy === "frames" ? splitByCut(allSpoken, storedCut) : { kept: allSpoken, removed: [] };

      // The model call belongs inside the step, not beside it. It is the
      // expensive and failure-prone half of writing a script — a bad key, a
      // rate limit, a provider outage — and throwing outside the wrapper left
      // no row at all for the one failure someone opens the history to
      // investigate. Measuring only the save reported five milliseconds for a
      // step that takes seconds.
      await runStep(job, "script-generated", async () => {
        const { edl, via } = await requestEdl(providers.script, {
          projectName: project.name,
          transcript: {
            text:
              storedCut?.decidedBy === "frames"
                ? keptSpoken.map((segment) => segment.text).join(" ")
                : spoken
                  ? (transcript?.text ?? "")
                  : "",
            segments: keptSpoken.map((segment) => ({
              start: segment.start,
              end: segment.end,
              text: segment.text,
              confidence: segment.confidence ?? undefined,
            })),
          },
          removedSpeech: removedSpoken.map((segment) => ({
            start: segment.start,
            end: segment.end,
            text: segment.text,
          })),
          tone: project.tone ?? ((await readBrandKit()).tone || undefined),
          audience: project.audience ?? undefined,
          instructions: project.instructions ?? undefined,
          systemPrompt: project.scriptPrompt ?? undefined,
          purpose: project.purpose ?? undefined,
          durationSeconds: metadata.durationSeconds,
          sceneBoundaries: analysis?.scenes.map((scene) => scene.start),
          visualScenes: analysis?.scenes,
        });
        // Kept inside the wrapper so a call that billed and then failed is
        // still attributed to the run that paid for it.
        await recordScriptUsage(project.id, providers.script.name, edl.usage, "script_generation", job.id);
        console.info(
          `[pipeline] ${project.id} script via ${via}: ${edl.scenes.length} scenes, ${edl.cuts.length} cuts`,
        );

        // A recording with nothing said in it still deserves a project: the
        // video, the bookends and a timeline to write narration onto. Storing an
        // empty script would only replace that with a script of no lines, and
        // failing the ingest would throw the upload away over a fact about the
        // file the user already knows.
        if (edl.scenes.length === 0) {
          scriptNote = spoken
            ? "No speech was found in this recording, so there is no narration yet."
            : "Nothing could be described in this recording, so there is no narration yet.";
          console.info(`[pipeline] ${project.id} produced no scenes; continuing without narration`);
          return { value: null, skipped: true, summary: { model: providers.script.name, scenes: 0 } };
        }

        const script = await saveScript(project.id, scenesFromEdl(edl), {
          provider: providers.script.name,
          edl,
          cards: edl.cards,
        });
        return {
          value: script,
          summary: {
            model: providers.script.name,
            scenes: script.scenes.length,
            words: script.scenes.reduce((total, scene) => total + wordCount(scene.script), 0),
          },
          snapshot: {
            scenes: script.scenes.map((scene) => ({
              index: scene.index,
              script: scene.script,
              sourceStart: scene.sourceStart ?? 0,
              sourceEnd: scene.sourceEnd ?? 0,
            })),
            edl,
          },
        };
      });
    } else {
      // Neither words nor a description of the picture — which happens when a
      // silent recording arrives with no visual provider configured. There is
      // genuinely nothing to write from, and refusing the upload over it would
      // throw away a video the user can still narrate by hand. The step still
      // reports, so this leaves a row rather than a hole in the history.
      scriptNote =
        "This recording has no speech, and no visual provider is configured to describe it, so there is no narration yet.";
      await runStep(job, "script-generated", async () => ({ value: null, skipped: true }));
    }
    await report("script-generated", 0.5);

    // 4b. Cut, for a recording nobody spoke over -----------------------------
    //
    // The silence-based cut above needs speech to find dead air against, so on
    // a silent recording it declines. That left the whole take playing under a
    // script written for it — six lines totalling 54 seconds spread across 6:33
    // of screen, which is out of step in the other direction.
    //
    // It runs here rather than beside the other cut because it needs the script
    // that step is written before, and the script is what carries the answer:
    // each scene names the stretch it describes and how long its line takes.
    if (!spoken) {
      await planNarrationFit(job, project.id, metadata.durationSeconds);
    }

    // 6. Actions -------------------------------------------------------------
    // Mode A wins. A recorder that reported interaction metadata knew which
    // element was clicked and what it was called; video analysis can only tell
    // that the picture changed. Running the detector anyway would add
    // lower-quality duplicates beside facts we already have.
    const ingested = await prisma.action.count({ where: { projectId: project.id, source: "metadata" } });

    if (ingested > 0) {
      console.info(`[pipeline] ${project.id} using ${ingested} recorded actions; skipping video analysis`);
      await runStep(job, "actions-detected", async () => ({ value: null, skipped: true, summary: { ingested } }));
    } else {
      await runStep(job, "actions-detected", async () => {
        const actions = await providers.vision.analyzeVideo({
          videoPath: sourcePath,
          durationSeconds: metadata.durationSeconds,
          width: metadata.width ?? 1920,
          height: metadata.height ?? 1080,
        });
        const saved = await saveActions(project.id, actions);
        const byType: Record<string, number> = {};
        const bySource: Record<string, number> = {};
        for (const action of saved) {
          byType[action.type] = (byType[action.type] ?? 0) + 1;
          bySource[action.source] = (bySource[action.source] ?? 0) + 1;
        }
        return {
          value: saved,
          summary: { total: saved.length, byType, bySource },
          snapshot: {
            actions: saved.map((action) => ({
              timestamp: action.timestamp,
              type: action.type,
              source: action.source,
              label: action.label,
            })),
          },
        };
      });
    }
    await report("actions-detected", 0.62);

    // 7. Voice ---------------------------------------------------------------
    const scenes = await prisma.scene.findMany({
      where: { projectId: project.id, scriptRef: { isCurrent: true } },
      orderBy: { index: "asc" },
    });

    let voiceNote: string | null = null;
    if (scenes.length > 0) {
      try {
        await runStep(job, "voice-generated", async () => {
          const made = await synthesiseVoice(
            project.id,
            scenes.map((scene) => ({ id: scene.id, script: scene.script })),
            defaultVoiceId(settings),
            providers.voice,
            storage,
            async (done, total) => report("voice-generated", 0.62 + 0.25 * (done / Math.max(1, total))),
            job.id,
          );
          const wanted = scenes.filter((scene) => scene.script.trim().length > 0).length;
          return {
            value: made,
            // Voice generation is deliberately non-fatal: a provider that
            // rate-limits part-way leaves some clips and not all, and the count
            // is the only honest signal that it degraded rather than succeeded.
            summary: {
              made: made.length,
              wanted,
              degraded: made.length < wanted,
              totalSeconds: made.reduce((total, clip) => total + clip.duration, 0),
            },
            // No snapshot: nothing diffs voice. A clip list without the line
            // each clip speaks cannot show what a re-voice changed, so keeping
            // it would only weigh down the JSON column.
          };
        });
      } catch (error) {
        // Narration is the one step whose failure should not cost the project.
        // The recording, transcript, script and actions are all already stored,
        // and the timeline is perfectly renderable using the original audio —
        // so finish the draft and say what is missing rather than discarding it.
        voiceNote = await voiceFailureNote(project.id, scenes.length, error);
        console.warn(`[pipeline] ${project.id} ${voiceNote}`);
      }
    } else {
      // No script means no lines to narrate, which is the normal outcome for a
      // recording nobody spoke over.
      await runStep(job, "voice-generated", async () => ({ value: null, skipped: true }));
    }
    await report("voice-generated", 0.88);

    // 8. Timeline ------------------------------------------------------------
    const assembled = await runStep(job, "timeline-built", async () => {
      const built = await assembleTimeline(project.id);
      await attachBookendVoice(project.id, built);
      const saved = await saveTimeline(project.id, built.timeline, "pipeline");
      return {
        value: built,
        summary: { version: saved.version, warnings: built.warnings.length },
        snapshot: timelineStats(saved.version, built.timeline),
      };
    });
    await report("timeline-built", 0.97);

    // The thumbnail, now that there is a card to photograph. Deliberately after
    // the timeline rather than beside the ffmpeg grab at ingest: the HEAD card
    // does not exist until here.
    await captureCardThumbnail(project.id, assembled.timeline, storage);

    await prisma.project.update({ where: { id: project.id }, data: { status: "ready" } });
    await report("ready", 1);

    if (assembled.warnings.length > 0) {
      console.info(`[pipeline] ${project.id} completed with notes: ${assembled.warnings.join(" | ")}`);
    }
    void transcriptSegments;

    // Surfaced on the project screen: the job is done and the draft is usable,
    // but the user needs to know narration is missing.
    // Both notes matter to the user; neither is a failure.
    return [scriptNote, voiceNote].filter(Boolean).join(" ") || null;
  } finally {
    // Never rejects, so a job that failed still reports its own error.
    await openable;
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Tightens the recording by removing stretches with nothing in them.
 *
 * Writes a second copy of the video rather than teaching the timeline to skip
 * ranges. A timeline of segments would mean every timestamp in the project —
 * actions, captions, narration placement, focus effects — needing to be read
 * through a cut list at the point of use, and one missed conversion puts a zoom
 * on the wrong moment. One trimmed file keeps a single clock.
 *
 * The original is never touched, and the plan is stored rather than applied to
 * the transcript, so switching it off is a delete.
 */
export async function runAutoCutPipeline(job: Job, report: ReportProgress): Promise<string | null> {
  // A reviewed cut is already decided. Planning again here would overwrite the
  // windows somebody just approved with a fresh guess, which is the opposite of
  // finalising them.
  const autoCutPayload = readAutoCutPayload(job.payload);
  if (autoCutPayload.finalise) return runRecutPipeline(job, report);

  // Asking again for the same script: the windows are re-chosen, the words are
  // not. Re-running the script here would change what is said, which is a
  // different request from "try that cut again".
  if (autoCutPayload.refit) {
    const asset = await prisma.videoAsset.findFirst({ where: { projectId: job.projectId, kind: "source" } });
    await planNarrationFit(job, job.projectId, asset?.durationSeconds ?? 0);
    return runRecutPipeline(job, report);
  }

  const storage = createStorage();

  // Re-encoding the recording takes minutes, and for all of them the project
  // was still reporting `ready`. Anything reading that status — the dashboard,
  // and until now the editor — was told the project was idle while a job was
  // rewriting its master file.
  await prisma.project.update({ where: { id: job.projectId }, data: { status: "processing" } });

  if (autoCutPayload.enabled === false) return restoreFullRecording(job, storage, report);

  const project = await prisma.project.findUnique({
    where: { id: job.projectId },
    include: {
      assets: true,
      transcript: { include: { segments: { orderBy: { index: "asc" } } } },
      actions: { orderBy: { timestamp: "asc" } },
    },
  });
  if (!project) throw new NotFoundError("Project");

  const source = project.assets.find((asset) => asset.kind === "source");
  if (!source) throw new NotFoundError("Source recording");

  const duration = source.durationSeconds ?? 0;

  // Ask the model first; fall back to the arithmetic. The heuristic only knows
  // whether someone was talking or clicking, so it keeps every long "generating
  // your report…" wait and every fumbled retry. A model reading the transcript
  // can tell those apart — but it is reading, not watching, so what it proposes
  // is checked against the recording before any of it is applied.
  //
  // The model call sits inside the wrapper rather than beside it, for the same
  // reason the script step does: deciding the cuts is the work this step names,
  // and a provider that stalls for thirty seconds before the heuristic takes
  // over is precisely what someone opens the history to find.
  // What the vision pass saw. Loaded here rather than left on the row, because
  // until now the cut step was the one part of the pipeline that could not see
  // the screen — which is why a blinking cursor under narration was never cut.
  const visualScenes = videoAnalysisSchema.safeParse(project.videoAnalysis);

  const segments = project.transcript?.segments ?? [];
  const voiceSwitch = autoCutPayload.voiceOn !== undefined;
  const planned = await planAndStoreCuts(
    job,
    project.id,
    duration,
    segments,
    visualScenes.success ? visualScenes.data.scenes : undefined,
    { voiceOn: autoCutPayload.voiceOn },
  );
  let plan = planned.plan;

  // A silent recording's cut is the narration fitted inside the frame cuts, and
  // the frame plan just stored has neither the fitting nor the windows' new
  // ranges. Fitted again here so turning the voice off puts back the cut it had,
  // pins included, rather than a bare frame cut.
  if (voiceSwitch && planned.source === "frames" && !hasUsableSpeech(segments, duration)) {
    await planNarrationFit(job, project.id, duration, { voiceSwitch: true });
    const fitted = await prisma.project.findUnique({ where: { id: project.id }, select: { cutPlan: true } });
    plan = readCutPlan(fitted?.cutPlan) ?? plan;
  }

  // Said from what was actually chosen rather than from which way the switch
  // went: with frames switched off, or no scores, the voice going off still
  // leaves the cut following the transcript.
  const voiceNote = (nothingCut: boolean) =>
    planned.source === "frames"
      ? nothingCut
        ? "Cuts now follow the screen again, and there was nothing to cut."
        : "Cuts now follow the screen again."
      : "Cuts now follow your voice, so nothing you say is cut.";

  const rebuildTimeline = () =>
    runStep(job, "timeline-built", async () => {
      const assembled = await assembleTimeline(project.id);
      await attachBookendVoice(project.id, assembled);
      const saved = await saveTimeline(project.id, assembled.timeline, "autocut");
      return {
        value: assembled,
        summary: { version: saved.version, warnings: assembled.warnings.length },
        snapshot: timelineStats(saved.version, assembled.timeline),
      };
    });

  if (plan.removedSeconds < 1) {
    // A voice switch that leaves nothing to cut still changes the cut: the plan
    // now keeps the whole recording, so the saved timeline must stop playing the
    // old one.
    if (!autoCutPayload.realign) {
      await rebuildTimeline();
      await prisma.project.update({ where: { id: project.id }, data: { status: "ready" } });
      await report("ready", 1);
      return voiceNote(true);
    }
    // Nothing to do, but the project must not be left saying it is working.
    await prisma.project.update({ where: { id: project.id }, data: { status: "ready" } });
    await report("ready", 1);
    return "There was nothing worth cutting — the recording is already tight.";
  }

  await report("uploaded", 0.4);

  // Nothing is encoded. The plan is the edit: the composition plays the
  // original and skips what is not kept, so this is a database write and a
  // timeline rebuild rather than minutes of ffmpeg on a 4K master.
  //
  // The one thing that must be true is that the proxy covers the *original*.
  // Projects cut under the old scheme have a proxy built from the trimmed copy,
  // and playing it against source timings would show the wrong frames.
  await ensureProxyMatchesSource(project.id, source, storage);
  await report("actions-detected", 0.8);

  await prisma.project.update({
    where: { id: project.id },
    data: { cutPlan: plan as unknown as Prisma.InputJsonValue },
  });

  await rebuildTimeline();
  await report("timeline-built", 0.95);

  await prisma.project.update({ where: { id: project.id }, data: { status: "ready" } });

  // A voice switch re-plans the cut and nothing else. The script was written
  // for the recording as it stood, and rewriting it here would throw away
  // whatever was edited since for a change that is only about what is cut.
  if (!autoCutPayload.realign) {
    await report("ready", 1);
    return voiceNote(false);
  }

  // The words were written for the whole recording, and part of it has just
  // gone. Queued rather than run here: a rewrite is its own job with its own
  // step history, and it now filters the transcript to what survived, so this
  // is what actually aligns the script to the cut.
  //
  // It replaces the script, hand edits included. That is the cost of the
  // alignment, and the note says so rather than letting it be discovered.
  // Carries the voice preference through. The cut is the first job in the
  // chain now, so whatever was asked for in the rewrite pane arrives here and
  // has to reach the rewrite at the end of it.
  const asked = (job.payload ?? {}) as { voice?: boolean; voiceId?: string };
  const realign = await jobQueue.enqueue({
    projectId: project.id,
    type: "script",
    payload: { voice: asked.voice ?? false, voiceId: asked.voiceId } as Prisma.InputJsonValue,
  });
  console.info(`[autocut] ${project.id} queued script job ${realign.id} to match the cut`);

  await report("ready", 1);

  const takes = plan.keeps.length;
  return (
    `Cut ${plan.removedSeconds.toFixed(0)}s of dead air across ${takes} take${takes === 1 ? "" : "s"}. ` +
    "Rewriting the narration to match — any edits you made to the script will be replaced."
  );
}

/**
 * Decides the cuts and stores them, before anything is written over the result.
 *
 * Shared by the processing run and the auto-cut job so the two cannot disagree
 * about what a cut is. It writes `cutPlan` and nothing else: the script step
 * that follows reads it through `assembleTimeline`, so the narration is written
 * over what survives rather than over footage that is about to go.
 */
/**
 * Cuts a silent recording down to the length of the script written for it.
 *
 * The scenes are read back from the database rather than passed in, so this
 * works the same on a first upload and on a rewrite: whatever the script step
 * just stored is what the cut is fitted to.
 */
async function planNarrationFit(
  job: Job,
  projectId: string,
  durationSeconds: number,
  options: { voiceSwitch?: boolean } = {},
): Promise<void> {
  const scenes = await prisma.scene.findMany({
    where: { projectId, type: "body" },
    orderBy: { index: "asc" },
    include: { voice: { select: { durationSeconds: true } } },
  });

  const narrated: (NarratedScene & { id: string; narration: string })[] = scenes
    .filter((scene) => scene.sourceStart !== null && scene.sourceEnd !== null)
    .map((scene) => ({
      id: scene.id,
      narration: scene.script,
      sourceStart: scene.sourceStart ?? 0,
      sourceEnd: scene.sourceEnd ?? 0,
      // The measured clip when there is one; the words when there is not.
      narrationSeconds:
        scene.voice.find((clip) => clip.durationSeconds > 0)?.durationSeconds ??
        estimatedNarrationSeconds(wordCount(scene.script)),
    }));

  if (narrated.length === 0) return;

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  const analysis = videoAnalysisSchema.safeParse(project?.videoAnalysis);
  // Frame cuts made first, for a silent recording. The fitting chooses only
  // from footage they kept, and the final keeps never include a removed wait.
  const frameStretches = (project?.cutPlan as { frameStretches?: FrameStretch[] } | null)?.frameStretches ?? [];

  // Windows somebody pinned on the review screen. A pin means "stop choosing
  // this one", so these are kept verbatim and never sent to the model — asking
  // again about a scene whose answer has been settled is how a pin gets quietly
  // overwritten by the next run.
  const pinned = new Map(
    ((project?.cutPlan as { windows?: { sceneId: string; pinned?: boolean }[] } | null)?.windows ?? [])
      .filter((window) => window.pinned)
      .map((window) => [window.sceneId, window as Record<string, unknown>]),
  );
  const visualScenes = analysis.success ? analysis.data.scenes : undefined;
  const actions = await prisma.action.findMany({
    where: { projectId },
    orderBy: { timestamp: "asc" },
    select: { timestamp: true },
  });
  const actionTimestamps = actions.map((action) => action.timestamp);

  // What each scene could play over. The arithmetic answer is always the first
  // candidate, so a model that declines to move and a model that never answered
  // land in the same place.
  const offered = narrated
    .filter((scene) => !pinned.has(scene.id))
    .map((scene) => ({
      scene,
      candidates: outsideStretches(
        narrationWindowCandidates(scene, { actions: actionTimestamps, visualScenes }),
        frameStretches,
      ),
    }));

  const chosen =
    offered.length > 0
      ? await chooseWindows(projectId, job.id, durationSeconds, offered, visualScenes, actionTimestamps)
      : { byScene: new Map<string, ChosenWindow>(), decidedBy: "narration" as const };

  const rechosen = offered.map(({ scene, candidates }) => {
    const pick = chosen.byScene.get(scene.id);
    // The model's range if it survives validation; the arithmetic window if not.
    const sized = pick ? clampNarrationWindow(scene, pick.start, pick.end) : null;
    const candidate = sized ?? candidates[0];
    const anchor = sized ? (sized.adjusted ? "model-adjusted" : "model") : candidates[0].anchor;
    return {
      sceneId: scene.id,
      narration: scene.narration,
      // The span the window sits inside. Drawn by the review screen, and the
      // bound a nudge is clamped to, so it travels with the window rather than
      // being looked up again from scenes that may since have been rewritten.
      sceneStart: scene.sourceStart,
      sceneEnd: scene.sourceEnd,
      start: candidate.start,
      end: candidate.end,
      anchor,
      // Recorded so the review screen can say why, and so a row the model did
      // not answer for is visibly a fallback rather than a judgement.
      reason: sized ? pick!.reason : "",
      confidence: sized ? pick!.confidence : null,
      candidates,
    };
  });

  // Back into script order, with the pinned ones left exactly as they were.
  const byScene = new Map(rechosen.map((window) => [window.sceneId, window]));
  const windows = narrated.map(
    (scene) => pinned.get(scene.id) ?? byScene.get(scene.id) ?? rechosen[0],
  ) as typeof rechosen;

  // Slivers left beside a removed wait are dropped, as `planFrameCuts` drops
  // them. A pinned window keeps its whole range, as the review screen saves it.
  const keeps = keepsForWindows(windows, frameStretches);
  const keptSeconds = Number(keeps.reduce((total, keep) => total + (keep.end - keep.start), 0).toFixed(3));
  const plan = {
    keeps,
    keptSeconds,
    removedSeconds: Number(Math.max(0, durationSeconds - keptSeconds).toFixed(3)),
    // Carried on the plan rather than only in the step record: the review screen
    // reads the project, and a reason that lives only in history cannot be shown
    // beside the window it explains.
    windows,
    decidedBy: chosen.decidedBy,
    frameStretches: frameStretches.length > 0 ? frameStretches : undefined,
  };

  await runStep(job, "cut-planned", async () => ({
    value: plan,
    skipped: plan.removedSeconds < 1,
    summary: {
      takes: plan.keeps.length,
      keptSeconds: plan.keptSeconds,
      removedSeconds: plan.removedSeconds,
      decidedBy: chosen.decidedBy,
      moved: windows.filter((window) => window.anchor !== "scene-start").length,
    },
    snapshot: { keeps: plan.keeps, removedSeconds: plan.removedSeconds },
  }));

  await storeCutPlan(projectId, plan, {
    voiceSwitch: options.voiceSwitch ?? false,
    durationSeconds,
    decidedBy: chosen.decidedBy,
    windows,
  });
  console.info(
    `[pipeline] ${projectId} cut fitted to narration by ${chosen.decidedBy}: ${plan.keptSeconds}s kept of ` +
      `${durationSeconds.toFixed(1)}s across ${plan.keeps.length} takes`,
  );
}

/**
 * Asks the cut provider which window each scene should play over.
 *
 * Through the cut provider rather than the script one, so `CUT_MODEL` can point
 * this at a different model without touching the writing — which is what makes
 * the choice measurable on its own.
 *
 * Every failure lands in the same place: no method, no answer, a thrown error,
 * or an id that was never offered all leave that scene on its arithmetic
 * window. Asking can improve the cut; it can never break it.
 */
async function chooseWindows(
  projectId: string,
  jobId: string | undefined,
  durationSeconds: number,
  offered: {
    scene: { id: string; narration: string; narrationSeconds: number; sourceStart: number; sourceEnd: number };
    candidates: WindowCandidate[];
  }[],
  visualScenes: AnalysedScene[] | undefined,
  actionTimestamps: number[],
): Promise<{ byScene: Map<string, ChosenWindow>; decidedBy: "narration-model" | "narration" }> {
  const empty = { byScene: new Map<string, ChosenWindow>(), decidedBy: "narration" as const };

  const settings = await resolveProviderSettings(projectId);
  const provider = createProviders(settings).cut;
  // A scene no longer than its own line has no window to choose; if every scene
  // is like that there is nothing to ask.
  if (!provider.chooseNarrationWindows) return empty;
  if (offered.every(({ scene }) => scene.sourceEnd - scene.sourceStart <= scene.narrationSeconds + 1)) return empty;

  try {
    const result = await provider.chooseNarrationWindows({
      durationSeconds,
      visualScenes,
      scenes: offered.map(({ scene }) => ({
        id: scene.id,
        narration: scene.narration,
        narrationSeconds: scene.narrationSeconds,
        sourceStart: scene.sourceStart,
        sourceEnd: scene.sourceEnd,
        // Moments worth looking at, not windows to pick between. The analysed
        // scenes travel separately and describe the whole span, so the model
        // reads what the recording shows rather than labels on options someone
        // else had already chosen.
        moments: actionTimestamps
          .filter((at: number) => at > scene.sourceStart && at < scene.sourceEnd)
          .map((at: number) => ({ at, kind: "action" })),
      })),
    });

    if (result.usage) {
      await recordScriptUsage(projectId, provider.name, result.usage, "cut_planning", jobId);
    }

    // Keyed by a scene we actually asked about. Whether the range itself is
    // usable is checked by `clampNarrationWindow` where the scene is in hand.
    const byScene = new Map<string, ChosenWindow>();
    for (const window of result.windows) {
      if (offered.some(({ scene }) => scene.id === window.sceneId)) byScene.set(window.sceneId, window);
    }
    if (byScene.size === 0) return empty;
    console.info(`[autocut] ${provider.name} chose ${byScene.size} of ${offered.length} narration windows`);
    return { byScene, decidedBy: "narration-model" };
  } catch (error) {
    // A worse cut, not a failed job.
    console.warn(`[autocut] window choice failed, keeping the arithmetic windows: ${(error as Error).message}`);
    return empty;
  }
}

/**
 * Writes a cut plan, or clears it when it removes too little to be worth one.
 *
 * The one place that rule lives. It was written out at every store, and a
 * voice switch needs it to bend the same way at all of them.
 */
async function storeCutPlan<P extends CutPlan>(
  projectId: string,
  plan: P | null,
  options: { voiceSwitch: boolean; durationSeconds: number; decidedBy: string; windows?: unknown[] },
): Promise<P | NoCutPlan | null> {
  const stored = cutPlanToStore(plan, options);
  await prisma.project.update({
    where: { id: projectId },
    data: { cutPlan: stored ? (stored as unknown as Prisma.InputJsonValue) : Prisma.DbNull },
  });
  return stored;
}

/**
 * Plans the cut from the screen or the transcript, stores it, and says which.
 *
 * `options.voiceOn` is only given by a voice switch, which is the one caller
 * that must never turn auto-cut off: see `cutPlanToStore`.
 */
async function planAndStoreCuts(
  job: Job,
  projectId: string,
  durationSeconds: number,
  segments: { start: number; end: number; text: string }[],
  visualScenes?: AnalysedScene[],
  options: { voiceOn?: boolean } = {},
): Promise<{ plan: CutPlan; source: CutSource }> {
  const stored = await prisma.project.findUnique({
    where: { id: projectId },
    select: { frameJudgement: true, cutPlan: true, timeline: { select: { data: true } } },
  });
  // A timeline that no longer validates reads as none, as `readPreviousTimeline` treats it.
  const savedTimeline = stored?.timeline?.data ? safeValidateTimeline(stored.timeline.data) : null;
  const voiceSwitch = options.voiceOn !== undefined;
  const voiceOn = options.voiceOn ?? originalVoiceOn(savedTimeline?.success ? savedTimeline.data : undefined);
  // Carried through a voice switch, so the windows and their pins are still
  // there when the voice goes off and the narration is fitted again.
  const previousWindows = voiceSwitch ? ((stored?.cutPlan as { windows?: unknown[] } | null)?.windows ?? []) : [];
  const choice = chooseCutSource({
    setting: readCutSourceSetting(),
    frameJudgement: stored?.frameJudgement,
    voiceOn,
  });

  if (choice.source === "frames") {
    const judgement = readFrameJudgement(stored?.frameJudgement)!;
    const actions = await prisma.action.findMany({
      where: { projectId },
      orderBy: { timestamp: "asc" },
      select: { timestamp: true },
    });
    // Narration windows pinned on the review screen. A pin means "this footage
    // stays", whichever method cut around it.
    const pinned = (
      (stored?.cutPlan as { windows?: { start: number; end: number; pinned?: boolean }[] } | null)?.windows ?? []
    )
      .filter((window) => window.pinned)
      .map(({ start, end }) => ({ start, end }));

    const framePlan = planFrameCuts({
      durationSeconds,
      scores: judgement.seconds,
      // A transcript judged silent is hallucinated words on a silent track; the
      // rest of the pipeline treats it as no speech, so it must not hold back
      // "still" cuts here either.
      speech: hasUsableSpeech(segments, durationSeconds) ? segments.map(({ start, end }) => ({ start, end })) : [],
      actions: actions.map((action) => action.timestamp),
      pinned,
      threshold: frameThreshold(),
    });
    const plan = {
      keeps: framePlan.keeps,
      keptSeconds: framePlan.keptSeconds,
      removedSeconds: framePlan.removedSeconds,
      decidedBy: "frames" as const,
      frameStretches: framePlan.stretches,
      ...(previousWindows.length > 0 ? { windows: previousWindows } : {}),
    };

    await runStep(job, "cut-planned", async () => ({
      value: plan,
      summary: {
        takes: plan.keeps.length,
        removedSeconds: plan.removedSeconds,
        keptSeconds: plan.keptSeconds,
        decidedBy: "frames",
        source: choice.reason,
        stretches: framePlan.stretches.map(
          (stretch) =>
            `${stretch.start.toFixed(1)}-${stretch.end.toFixed(1)}s ${stretch.reason === "waiting" ? "Waiting" : "Still"} ` +
            `${Math.round(stretch.confidence * 100)}%`,
        ),
      },
      snapshot: { keeps: plan.keeps, removedSeconds: plan.removedSeconds, stretches: framePlan.stretches },
    }));

    const kept = await storeCutPlan(projectId, plan, {
      voiceSwitch,
      durationSeconds,
      decidedBy: "frames",
      windows: previousWindows,
    });
    return { plan: kept ?? plan, source: "frames" };
  }

  console.info(`[autocut] ${projectId} cutting from the transcript: ${choice.reason}`);
  // The guard lives here rather than at the call sites, because there are two
  // of them: the upload pipeline and the Auto-cut button. Guarding only the
  // first left the button able to rebuild the very plan the pipeline had just
  // refused to write.
  //
  // Cutting is silence-detection, and silence is defined against speech. With
  // no real speech every second qualifies, and the step removes the recording
  // rather than the dead air — on one project, 45.7 seconds kept out of 393.6,
  // each surviving fragment sitting exactly where the transcriber had
  // hallucinated a word on a silent track.
  if (!hasUsableSpeech(segments, durationSeconds)) {
    const had = readCutPlan(stored?.cutPlan)?.keeps.length ? true : false;
    // A stale plan is worse than none: it is stored on the project and every
    // later assembly reads it, so declining to plan while leaving the last one
    // in place changes nothing at all. A voice switch replaces it with one that
    // keeps everything instead, so auto-cut stays on for the switch back.
    const kept = voiceSwitch
      ? await storeCutPlan(projectId, null, {
          voiceSwitch,
          durationSeconds,
          decidedBy: "transcript",
          windows: previousWindows,
        })
      : null;
    if (had && !voiceSwitch) {
      await prisma.project.update({ where: { id: projectId }, data: { cutPlan: Prisma.DbNull } });
      console.info(`[pipeline] ${projectId} cleared a cut plan built from a transcript now judged silent`);
    }
    await runStep(job, "cut-planned", async () => ({
      value: null,
      skipped: true,
      summary: {
        reason: "nobody spoke over this recording, so there is no silence to cut against",
        clearedPreviousPlan: had && !kept,
        source: choice.reason,
      },
    }));
    return { plan: kept ?? { keeps: [], removedSeconds: 0, keptSeconds: durationSeconds }, source: "transcript" };
  }

  const speech = segments.map((segment) => ({ start: segment.start, end: segment.end }));
  const actions = await prisma.action.findMany({
    where: { projectId },
    orderBy: { timestamp: "asc" },
    select: { timestamp: true },
  });

  const { plan } = await runStep(job, "cut-planned", async () => {
    const decision = await decideCuts(projectId, job.id, {
      durationSeconds,
      speech,
      actions: actions.map((action) => action.timestamp),
      segments,
      visualScenes,
    });
    return {
      value: decision,
      summary: {
        takes: decision.plan.keeps.length,
        removedSeconds: decision.plan.removedSeconds,
        keptSeconds: decision.plan.keptSeconds,
        offered: decision.candidates?.length ?? 0,
        chosen: decision.chosen?.length ?? 0,
        decidedBy: decision.decidedBy,
        source: choice.reason,
      },
      snapshot: {
        keeps: decision.plan.keeps,
        removedSeconds: decision.plan.removedSeconds,
        offered: decision.candidates ?? [],
        chosen: decision.chosen ?? [],
      },
    };
  });

  const kept = await storeCutPlan(projectId, plan, {
    voiceSwitch,
    durationSeconds,
    decidedBy: "transcript",
    windows: previousWindows,
  });
  return { plan: kept ?? plan, source: "transcript" };
}

/**
 * Works out what to remove, preferring the model and falling back to timings.
 *
 * A failure here is never fatal. Auto-cut that produces a worse edit is a
 * disappointment; auto-cut that errors because a third party was slow is a
 * broken button, and the heuristic is right there.
 */
async function decideCuts(
  projectId: string,
  jobId: string | undefined,
  input: {
    durationSeconds: number;
    speech: { start: number; end: number }[];
    actions: number[];
    segments: { start: number; end: number; text: string }[];
    /** What the vision pass saw, so a still picture can be judged. */
    visualScenes?: AnalysedScene[];
    /** Stretches the user pinned, which outrank the model completely. */
    pinned?: { start: number; end: number }[];
  },
): Promise<{
  plan: CutPlan;
  decidedBy: "model" | "timings";
  note: string | null;
  /** Kept for the step record: what was offered, and what came back. */
  candidates?: CutCandidate[];
  chosen?: { id: string; reason: string }[];
}> {
  const heuristic = () =>
    planCuts({ durationSeconds: input.durationSeconds, speech: input.speech, actions: input.actions });

  // What could go, decided by arithmetic before anything is asked. A candidate
  // contains no speech and no interaction by construction, so the model's whole
  // job is choosing from this list — it cannot name a stretch of its own.
  const candidates = findCutCandidates({
    durationSeconds: input.durationSeconds,
    speech: input.speech,
    actions: input.actions,
  });

  const settings = await resolveProviderSettings(projectId);
  const provider = createProviders(settings).cut;
  if (!provider.planCuts || input.segments.length === 0 || candidates.length === 0) {
    return { plan: heuristic(), decidedBy: "timings", note: null };
  }

  try {
    console.info(
      `[autocut] offering ${provider.name} ${candidates.length} removable stretches over ` +
        `${input.segments.length} transcript segments, ${input.durationSeconds.toFixed(1)}s`,
    );
    const chosen = await provider.planCuts({
      durationSeconds: input.durationSeconds,
      candidates,
      transcript: { segments: input.segments.map((s) => ({ start: s.start, end: s.end, text: s.text })) },
      visualScenes: input.visualScenes,
      actionTimestamps: input.actions,
    });
    await recordScriptUsage(projectId, provider.name, chosen.usage, "cut_planning", jobId);

    const plan = planCutsFromCandidates({
      durationSeconds: input.durationSeconds,
      candidates,
      removeIds: chosen.remove.map((entry) => entry.id),
      pinned: input.pinned,
    });
    const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    for (const entry of chosen.remove) {
      const candidate = byId.get(entry.id);
      console.info(
        candidate
          ? `[autocut]   ${entry.id} ${candidate.start.toFixed(1)}-${candidate.end.toFixed(1)}s: ${entry.reason}`
          : `[autocut]   ${entry.id} was never offered — ignored`,
      );
    }
    console.info(
      `[autocut] ${chosen.remove.length} of ${candidates.length} chosen → ${plan.keeps.length} takes kept, ` +
        `${plan.removedSeconds.toFixed(1)}s removed`,
    );
    return { plan, decidedBy: "model", note: null, candidates, chosen: chosen.remove };
  } catch (error) {
    console.warn(`[autocut] model could not choose cuts, using timings: ${(error as Error).message}`);
    return { plan: heuristic(), decidedBy: "timings", note: null };
  }
}

/**
 * Builds one preview proxy on demand, for a quality tier the project does not
 * have yet.
 *
 * Separate from ingest so that switching tiers costs one transcode rather than
 * reprocessing the project, and so the editor keeps working — on the tier it
 * already has — while this runs.
 */
/**
 * Re-runs the visual analysis on its own.
 *
 * Exists because the chain can legitimately come back empty: when every model
 * is busy, the right answer is to ask again later, and nothing else in the
 * pipeline offers to. Reaching for a rewrite instead would work — a rewrite
 * analyses when no cache exists — but it would also rewrite the script, which
 * is not what a button labelled "run it again" says it does.
 *
 * A project that already has an analysis costs nothing here: the cache is
 * returned and the run records as skipped.
 */
/**
 * Rebuilds the timeline from the cut plan already stored.
 *
 * The cheapest job there is: no model call, no transcription, no synthesis. It
 * exists because finalising a reviewed cut needs the timeline rebuilt and
 * nothing else — and every other job that rebuilds one also redoes the
 * expensive work that produced it, which would throw away the very windows the
 * reviewer just approved.
 */
async function runRecutPipeline(job: Job, report: ReportProgress): Promise<string | null> {
  await report("uploaded", 0.3);

  const assembled = await runStep(job, "timeline-built", async () => {
    const built = await assembleTimeline(job.projectId);
    await attachBookendVoice(job.projectId, built);
    const saved = await saveTimeline(job.projectId, built.timeline, "recut");
    return {
      value: built,
      summary: { version: saved.version, warnings: built.warnings.length },
      snapshot: timelineStats(saved.version, built.timeline),
    };
  });

  await prisma.project.update({ where: { id: job.projectId }, data: { status: "ready" } });
  await report("ready", 1);

  const body = assembled.timeline.sections.body;
  return `Rebuilt from the reviewed cut — ${body.segments.length || 1} takes, ${timelineDuration(
    assembled.timeline,
  ).toFixed(1)}s.`;
}

export async function runVisionPipeline(job: Job, report: ReportProgress): Promise<string | null> {
  const settings = await resolveProviderSettings(job.projectId);
  const storage = createStorage();

  const project = await prisma.project.findUnique({
    where: { id: job.projectId },
    include: {
      assets: { where: { kind: "source" }, orderBy: { createdAt: "desc" }, take: 1 },
      transcript: { include: { segments: { orderBy: { index: "asc" } } } },
    },
  });
  if (!project) throw new NotFoundError("Project");

  const source = project.assets[0];
  if (!source) throw new NotFoundError("Source recording");

  await report("uploaded", 0.1);

  const outcome = await runStep(job, "visuals-analysed", async () => {
    const result = await analyseVisuals(
      project.id,
      job.id,
      await storage.resolvePath(source.key),
      source.durationSeconds ?? 0,
      (project.transcript?.segments ?? []).map((segment) => ({
        start: segment.start,
        end: segment.end,
        text: segment.text,
      })),
      settings,
    );
    const described = result.kind === "analysed" || result.kind === "cached" ? result.result : null;

    return {
      value: result,
      skipped: result.kind !== "analysed",
      error: result.kind === "failed" ? result.message : undefined,
      summary: { outcome: result.kind, model: described?.model ?? null, scenes: described?.scenes.length ?? 0 },
      snapshot: described ? { scenes: described.scenes } : undefined,
    };
  });

  await report("ready", 1);

  // A note rather than a thrown error: the job did what it was asked, and the
  // step row already carries the reason. Failing it would put the same failure
  // in two places and invite the worker to retry the whole thing.
  if (outcome.kind === "failed") return "The visual analysis could not be completed. Every model was busy.";
  if (outcome.kind === "unconfigured") return "No visual analyser is configured, so there is nothing to run.";
  if (outcome.kind === "no-frames") return "No frames could be extracted from this recording.";
  if (outcome.kind === "cached") return "This recording had already been described; nothing was re-run.";
  return null;
}

export async function runProxyPipeline(job: Job, report: ReportProgress): Promise<string | null> {
  const storage = createStorage();
  const payload = (job.payload ?? {}) as { width?: number };
  const width = Math.min(3840, Math.max(320, Math.round(payload.width ?? previewWidth())));

  const project = await prisma.project.findUnique({
    where: { id: job.projectId },
    include: { assets: true },
  });
  if (!project) throw new NotFoundError("Project");

  // Always the original. Cuts are ranges over it rather than a separate file,
  // so a proxy of anything else would put the preview's frames out of step with
  // the timeline's source times.
  const master = project.assets.find((asset) => asset.kind === "source");
  if (!master) throw new NotFoundError("Source recording");

  const existing = project.assets.find((asset) => asset.kind === "proxy" && asset.width === width);
  if (existing) {
    // The job still ran, so the history says so. A tier that was already there
    // is the commonest outcome of this pipeline and leaving it unrecorded would
    // make the job look like it never happened.
    await runStep(job, "proxy-built", async () => ({
      value: null,
      skipped: true,
      summary: { requestedWidth: width, width: existing.width ?? 0 },
    }));
    return null;
  }

  await report("uploaded", 0.1);
  await runStep(job, "proxy-built", async () => {
    const proxy = await buildProxy(
      project.id,
      await storage.resolvePath(master.key),
      storage,
      snapFps(master.fps ?? 30),
      width,
    );
    return {
      value: proxy,
      // `buildProxy` swallows its own failures — a preview is cosmetic and must
      // never fail a job — so nothing would be thrown for the wrapper to catch.
      // A null result is the only signal that the transcode did not happen, and
      // recording it as skipped beats recording a success that produced no file.
      skipped: proxy === null,
      summary: {
        requestedWidth: width,
        width: proxy?.width ?? 0,
        height: proxy?.height ?? 0,
        // A proxy shorter than its master is the exact fault
        // `ensureProxyMatchesSource` exists to repair, so the length is worth
        // keeping beside the size.
        durationSeconds: proxy?.durationSeconds ?? 0,
        bytes: proxy?.sizeBytes ?? 0,
      },
    };
  });
  await report("ready", 1);

  await prisma.project.update({ where: { id: project.id }, data: { status: "ready" } });
  return `Preview proxy ready at ${width}px.`;
}

/**
 * What a visual model saw, or nothing at all.
 *
 * Optional by design. Most projects have no Gemini key, and the pipeline has
 * always worked without one — the transcript says what was said and the
 * recorder metadata says what was clicked. This adds what neither can: what
 * was actually on screen. Absent, everything downstream behaves exactly as
 * before, which is why a missing key skips rather than fails.
 *
 * Cached on the project. It is the most expensive call here and the least
 * likely to change — the recording is fixed, so its description is too — and
 * a retry of a later stage must not pay for it again.
 */
/**
 * Attempts for the visual call, and how long to wait between them.
 *
 * Fewer than voice: each attempt sends every keyframe again, so a long retry
 * chain on a busy model is expensive in a way a single clip is not.
 */
const VISION_ATTEMPTS = 3;
const VISION_BACKOFF_MS = 2000;

/**
 * What a visual analysis turned out to be.
 *
 * Distinguished because the step history could not: every one of these used to
 * return null, and the wrapper recorded all of them as `skipped`. A sixteen
 * second failure and a no-op the pipeline never attempted produced identical
 * rows, and the reason went to a log rather than the row built to hold it.
 */
type VisualOutcome =
  | { kind: "analysed"; result: VideoAnalysisResult }
  | { kind: "cached"; result: VideoAnalysisResult }
  | { kind: "unconfigured" }
  | { kind: "no-frames" }
  | { kind: "failed"; message: string };

async function analyseVisuals(
  projectId: string,
  jobId: string,
  sourcePath: string,
  durationSeconds: number,
  transcript: { start: number; end: number; text: string }[],
  settings: Awaited<ReturnType<typeof resolveProviderSettings>>,
): Promise<VisualOutcome> {
  const analyser = createRegistry(settings).getVideoAnalyzer();
  if (!analyser) return { kind: "unconfigured" };

  const cached = await prisma.project.findUnique({ where: { id: projectId }, select: { videoAnalysis: true } });
  if (cached?.videoAnalysis) {
    const parsed = videoAnalysisSchema.safeParse(cached.videoAnalysis);
    if (parsed.success) {
      console.info(`[vision] ${projectId} reusing cached analysis (${parsed.data.scenes.length} scenes)`);
      return { kind: "cached", result: parsed.data };
    }
  }

  const scratch = await tempDir();
  try {
    const sceneChanges = await detectSceneChanges(sourcePath, Number(process.env.VISION_SCENE_THRESHOLD ?? 0.25));
    // More frames when nothing was said. Beside a transcript the analysis is
    // context and a dozen frames is plenty; without one it is the only thing
    // the script has, and a dozen frames over three minutes is five scenes to
    // narrate half a minute each from.
    const max = transcript.length > 0 ? 12 : 24;
    const keyframes = await extractKeyframes(sourcePath, scratch, { durationSeconds, sceneChanges, max });
    if (keyframes.length === 0) return { kind: "no-frames" };

    console.info(`[vision] ${projectId} sending ${keyframes.length} frames to ${analyser.name}`);
    // Gemini answers a demand spike with 503 and says to try again later. That
    // error is raised as retryable; without this the flag was computed and
    // discarded, so a temporary spike permanently cost the analysis — after the
    // frame extraction above had already been paid for.
    const analysis = await withRetry(() => analyser.analyzeVisuals({ durationSeconds, keyframes, transcript }), {
      attempts: VISION_ATTEMPTS,
      backoffMs: VISION_BACKOFF_MS,
      label: "vision",
    });

    // Tokens when the provider reports them, frames only when it does not.
    // Frames are deliberately unpriced, so recording them for a call that does
    // report its tokens showed the pipeline's most expensive step as free.
    await recordUsage(
      projectId,
      analysis.usage
        ? {
            provider: analyser.name === "gemini" ? "gemini" : "openrouter",
            kind: "vision",
            operation: "video_analysis",
            jobId,
            model: analysis.model,
            quantity: analysis.usage.inputTokens + analysis.usage.outputTokens,
            unit: "tokens",
            inputTokens: analysis.usage.inputTokens,
            outputTokens: analysis.usage.outputTokens,
          }
        : {
            provider: analyser.name === "gemini" ? "gemini" : "openrouter",
            kind: "vision",
            operation: "video_analysis",
            jobId,
            model: analysis.model,
            quantity: keyframes.length,
            unit: "frames",
          },
    );

    await prisma.project.update({
      where: { id: projectId },
      data: { videoAnalysis: analysis as unknown as Prisma.InputJsonValue },
    });
    console.info(`[vision] ${projectId} described ${analysis.scenes.length} scenes`);
    return { kind: "analysed", result: analysis };
  } catch (error) {
    // Never fatal. A failed description costs the project its richest context;
    // failing the upload over it would cost the project everything.
    console.warn(`[vision] ${projectId} analysis failed, continuing without it: ${(error as Error).message}`);
    return { kind: "failed", message: (error as Error).message };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Saves how sure OpenAI Decisions is, second by second, that the screen is
 * waiting or still. Never fatal: without scores, cuts come from the transcript.
 */
async function judgeFrames(
  job: Job,
  projectId: string,
  sourcePath: string,
  segments: { start: number; end: number; text: string }[],
  durationSeconds: number,
  settings: Awaited<ReturnType<typeof resolveProviderSettings>>,
  report: ReportProgress,
): Promise<void> {
  // Set when the job is cancelled part way, so the step says so rather than "failed".
  let cancelled = false;
  await runStep(job, "frames-judged", async () => {
    if (readCutSourceSetting() !== "frames") {
      return { value: null, skipped: true, summary: { outcome: "switched-off" } };
    }
    const apiKey = (settings.openaiApiKey ?? process.env.OPENAI_API_KEY)?.trim();
    if (!apiKey) return { value: null, skipped: true, summary: { outcome: "unconfigured" } };

    let scratch: string | null = null;
    const judge = new DecisionsFrameJudge(apiKey);
    try {
      const existing = await prisma.project.findUnique({ where: { id: projectId }, select: { frameJudgement: true } });
      if (readFrameJudgement(existing?.frameJudgement)) {
        return { value: null, skipped: true, summary: { outcome: "cached" } };
      }

      scratch = await tempDir();
      const frames = await extractFramesPerSecond(sourcePath, scratch);
      // Nothing to ask about, and an empty judgement saved would read as scored.
      if (frames.length === 0) return { value: null, skipped: true, summary: { outcome: "no-frames" } };

      const { judgement, inputTokens } = await judgeRecording({
        frames,
        // Words on a recording judged silent are the transcriber hallucinating
        // over a silent track. Sent as "said over these frames" they would make
        // a still screen read as one being explained.
        segments: hasUsableSpeech(segments, durationSeconds)
          ? segments.map(({ start, end, text }) => ({ start, end, text }))
          : [],
        judge,
        // Hundreds of requests can outlast JOB_STALE_MINUTES, and a job that
        // reports nothing for that long is reclaimed as dead. Reported every
        // tenth second, inside the share of the bar that ends at the cut, and
        // the answer is how a cancel reaches a run this long.
        onProgress: async (done, total) => {
          if (done % 10 !== 0 && done !== total) return true;
          const wanted = await report("transcribed", 0.35 + 0.09 * (done / total));
          if (!wanted) cancelled = true;
          return wanted;
        },
      });

      await recordUsage(projectId, {
        provider: "openai",
        kind: "vision",
        operation: "cut_planning",
        jobId: job.id,
        model: judge.model,
        quantity: inputTokens,
        unit: "tokens",
        inputTokens,
        outputTokens: 0,
      });
      await prisma.project.update({
        where: { id: projectId },
        data: { frameJudgement: judgement as unknown as Prisma.InputJsonValue },
      });
      console.info(`[frames] ${projectId} judged ${judgement.seconds.length} seconds (${inputTokens} tokens)`);
      return {
        value: judgement,
        summary: { outcome: "judged", seconds: judgement.seconds.length, inputTokens, model: judge.model },
      };
    } catch (error) {
      console.warn(
        `[frames] ${projectId} judging failed, cuts will come from the transcript: ${(error as Error).message}`,
      );
      // Requests that succeeded before the failure were still billed.
      if (error instanceof FrameJudgingError && error.inputTokens > 0) {
        await recordUsage(projectId, {
          provider: "openai",
          kind: "vision",
          operation: "cut_planning",
          jobId: job.id,
          model: judge.model,
          quantity: error.inputTokens,
          unit: "tokens",
          inputTokens: error.inputTokens,
          outputTokens: 0,
        }).catch((usageError) =>
          console.warn(
            `[frames] ${projectId} could not record usage for the failed run: ${(usageError as Error).message}`,
          ),
        );
      }
      return {
        value: null,
        skipped: true,
        error: (error as Error).message,
        summary: { outcome: cancelled ? "cancelled" : "failed" },
      };
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

/**
 * Asks the editor for an edit decision list, falling back to a plain script.
 *
 * The EDL is what the pipeline wants — it carries why each scene exists and how
 * sure the model was — but a provider is not required to produce one, and the
 * mock in CI does not. Rather than branch at every call site, this returns the
 * richer document either way: a plain script is normalised into an EDL where
 * every scene is shown, unexplained and fully trusted, which is exactly what a
 * plain script means.
 */
async function requestEdl(
  provider: ProviderBundle["script"],
  input: EditorInput,
): Promise<{ edl: Edl; via: "edl" | "script" }> {
  if (provider.generateEditDecisionList) {
    return { edl: await provider.generateEditDecisionList(input), via: "edl" };
  }

  const generated = await provider.generateScript(input);
  const edl = edlFromLegacyScenes(
    generated.scenes.map((scene) => ({
      id: scene.id,
      script: scene.script,
      sourceStart: scene.sourceStart,
      sourceEnd: scene.sourceEnd,
    })),
  );
  return { edl: { ...edl, usage: generated.usage, cards: generated.cards }, via: "script" };
}

/** The narration an EDL asks for, in the shape `saveScript` stores. */
function scenesFromEdl(edl: Edl): { id: string; script: string; sourceStart: number; sourceEnd: number }[] {
  return shownScenes(edl).map((scene) => ({
    id: scene.id,
    script: scene.narration,
    sourceStart: scene.source.start,
    sourceEnd: scene.source.end,
  }));
}

/**
 * The structural shape of a timeline, which is what `diffTimeline` compares.
 *
 * Stored instead of the document itself. A timeline is the largest artifact the
 * pipeline produces and it is rebuilt from scratch on every run, so keeping ten
 * whole copies per project would cost megabytes to say what these three numbers
 * already say.
 */
function timelineStats(version: number, timeline: Timeline): TimelineSnapshotStats {
  const tracks: Record<string, number> = {};
  for (const track of timeline.audio) tracks[track.role] = (tracks[track.role] ?? 0) + 1;
  return { version, durationSeconds: timelineDuration(timeline), tracks };
}

/**
 * Makes sure the preview proxy is a copy of the original recording.
 *
 * Only projects cut under the old scheme need this. Their proxy was built from
 * the trimmed file, so it is shorter than the master and its frame at any given
 * second is a different frame — play it against a timeline that now addresses
 * source times and the preview shows the wrong picture, silently.
 *
 * A duration within a second of the master is treated as already correct;
 * transcodes are the expensive thing here and re-running one on every cut would
 * put back exactly the cost this change removed.
 */
async function ensureProxyMatchesSource(
  projectId: string,
  source: { key: string; durationSeconds: number | null; fps: number | null },
  storage: ReturnType<typeof createStorage>,
): Promise<void> {
  const expected = source.durationSeconds ?? 0;
  const proxy = await prisma.videoAsset.findFirst({ where: { projectId, kind: "proxy" } });
  if (proxy && expected > 0 && Math.abs((proxy.durationSeconds ?? 0) - expected) < 1) return;

  await buildProxy(projectId, await storage.resolvePath(source.key), storage, snapFps(source.fps ?? 30));
}

/** Puts the untouched recording back and forgets the plan. */
async function restoreFullRecording(
  job: Job,
  storage: ReturnType<typeof createStorage>,
  report: ReportProgress,
): Promise<string> {
  const projectId = job.projectId;
  const source = await prisma.videoAsset.findFirst({ where: { projectId, kind: "source" } });
  if (!source) throw new NotFoundError("Source recording");

  // Forgetting the plan is the whole job. There is no trimmed file to throw
  // away and no proxy to rebuild, because the cut never touched either.
  await prisma.project.update({ where: { id: projectId }, data: { cutPlan: Prisma.DbNull } });

  // Switching auto-cut off is still a run of the same job, and the history for
  // `cut-planned` is where the answer to "when did the cuts disappear?" lives.
  // A skipped run says the plan was dropped on purpose; no run at all says
  // nothing.
  await runStep(job, "cut-planned", async () => ({ value: null, skipped: true }));

  await ensureProxyMatchesSource(projectId, source, storage);
  await report("actions-detected", 0.6);

  await runStep(job, "timeline-built", async () => {
    const assembled = await assembleTimeline(projectId);
    await attachBookendVoice(projectId, assembled);
    const saved = await saveTimeline(projectId, assembled.timeline, "autocut-off");
    return {
      value: assembled,
      summary: { version: saved.version, warnings: assembled.warnings.length },
      snapshot: timelineStats(saved.version, assembled.timeline),
    };
  });

  await prisma.project.update({ where: { id: projectId }, data: { status: "ready" } });
  await report("ready", 1);
  return "The full recording is back.";
}

/**
 * Rewrites the narration from the stored transcript and rebuilds the timeline.
 *
 * Wanted whenever the script came out wrong — most often because the speaker
 * repeated themselves and the first pass narrated each repetition — and the
 * alternative is re-uploading the recording, which would throw away the
 * transcript, the actions and every edit made since.
 *
 * The new scenes have new ids, so existing narration no longer matches any of
 * them and drops out of the timeline. That is the honest outcome: the words
 * changed, so the audio for them no longer exists, and the recording's own
 * audio comes back until the user generates it again.
 */
export async function runScriptPipeline(job: Job, report: ReportProgress): Promise<string | null> {
  const providers = createProviders(await resolveProviderSettings(job.projectId));

  const project = await prisma.project.findUnique({
    where: { id: job.projectId },
    include: {
      transcript: { include: { segments: { orderBy: { index: "asc" } } } },
      assets: { where: { kind: "source" }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!project) throw new NotFoundError("Project");
  if (!project.transcript || project.transcript.segments.length === 0) {
    throw new AppError("This project has no transcript to rewrite from", 400, "not_ready");
  }
  // Bound here because the guard above narrows `project.transcript` only in
  // this scope, and the generation below now runs inside a closure.
  const transcript = project.transcript;

  // Only what survived the cut.
  //
  // A rewrite used to be handed the whole transcript regardless, so after
  // tightening a recording the model wrote narration for stretches that are no
  // longer in the video. Filtering here is what makes a rewrite after a cut
  // produce a script for the cut — the alignment the interface implies but
  // nothing was doing.
  const cutPlan = readCutPlan(project.cutPlan);
  const keeps = cutPlan?.keeps.length ? cutPlan.keeps : null;
  const { kept: spoken, removed: removedSpoken } = keeps
    ? splitByCut(transcript.segments, cutPlan as { keeps: { start: number; end: number }[]; decidedBy?: string })
    : { kept: transcript.segments, removed: [] };

  await report("transcribed", 0.2);

  // What is on screen, which the rewrite used to throw away.
  //
  // The process pipeline passes this to `requestEdl`; the rewrite did not, so
  // every rewrite wrote from the transcript alone and discarded the most
  // expensive context the pipeline produces. Reused from the cache when it is
  // there, and produced when it is not — a project whose first analysis failed
  // would otherwise stay visually blind for ever, with nothing offering to fix
  // it.
  const settings = await resolveProviderSettings(job.projectId);
  const storage = createStorage();
  const source = project.assets[0];

  const visuals = await runStep(job, "visuals-analysed", async () => {
    if (!source) return { value: null, skipped: true, summary: { outcome: "no-source" } };

    const outcome = await analyseVisuals(
      project.id,
      job.id,
      await storage.resolvePath(source.key),
      source.durationSeconds ?? 0,
      transcript.segments.map((segment) => ({ start: segment.start, end: segment.end, text: segment.text })),
      settings,
    );
    const described = outcome.kind === "analysed" || outcome.kind === "cached" ? outcome.result : null;

    return {
      value: described,
      skipped: outcome.kind !== "analysed",
      error: outcome.kind === "failed" ? outcome.message : undefined,
      summary: { outcome: outcome.kind, model: described?.model ?? null, scenes: described?.scenes.length ?? 0 },
      snapshot: described ? { scenes: described.scenes } : undefined,
    };
  });

  // The same step name the process pipeline records, deliberately. A rewrite is
  // a second run of `script-generated` on the same project, which is what lets
  // the history page diff it against the draft it replaced — the whole reason
  // this is recorded at all.
  //
  // The model call is inside the wrapper for the reason the process pipeline's
  // is: it is the expensive, failure-prone half of the step, and a rate limit
  // that throws outside the wrapper leaves no row for the failure.
  const edl = await runStep(job, "script-generated", async () => {
    const generated = await requestEdl(providers.script, {
      projectName: project.name,
      transcript: {
        text: spoken.map((segment) => segment.text).join(" "),
        segments: spoken.map((segment) => ({
          start: segment.start,
          end: segment.end,
          text: segment.text,
          confidence: segment.confidence ?? undefined,
        })),
      },
      tone: project.tone ?? ((await readBrandKit()).tone || undefined),
      audience: project.audience ?? undefined,
      instructions: project.instructions ?? undefined,
      systemPrompt: project.scriptPrompt ?? undefined,
      purpose: project.purpose ?? undefined,
      durationSeconds: visuals?.duration,
      sceneBoundaries: visuals?.scenes.map((scene) => scene.start),
      visualScenes: visuals?.scenes,
      removedSpeech: removedSpoken.map((segment) => ({ start: segment.start, end: segment.end, text: segment.text })),
    });

    // Kept inside the wrapper so a call that billed and then failed is still
    // attributed to the run that paid for it.
    await recordScriptUsage(project.id, providers.script.name, generated.edl.usage, "script_generation", job.id);
    const script = await saveScript(project.id, scenesFromEdl(generated.edl), {
      provider: providers.script.name,
      edl: generated.edl,
      cards: generated.edl.cards,
    });

    return {
      value: generated.edl,
      summary: {
        model: providers.script.name,
        scenes: script.scenes.length,
        words: script.scenes.reduce((total, scene) => total + wordCount(scene.script), 0),
      },
      // The same shape the process pipeline writes, so `diffScenes` reads a
      // draft and its rewrite through one code path.
      snapshot: {
        scenes: script.scenes.map((scene) => ({
          index: scene.index,
          script: scene.script,
          sourceStart: scene.sourceStart ?? 0,
          sourceEnd: scene.sourceEnd ?? 0,
        })),
        edl: generated.edl,
      },
    };
  });
  await report("script-generated", 0.6);

  // A rewrite changes what the narration says and how long it takes, so a cut
  // fitted to the old script no longer fits. Refitted here for the same reason
  // it is planned on upload — and only for the recordings that need it, since a
  // recording somebody spoke over is cut against its own silence instead.
  if (!hasUsableSpeech(project.transcript?.segments ?? [], visuals?.duration ?? 0)) {
    await planNarrationFit(job, project.id, visuals?.duration ?? 0);
  }

  // Rebuilt now only when nothing else is coming. With voice queued behind it
  // this would publish a timeline whose narration has been deleted and not yet
  // replaced — a minute of the editor showing no narration at all. Leaving the
  // previous one in place keeps the old audio audible until the new arrives,
  // which is a stale video rather than a broken one.
  const payloadPeek = (job.payload ?? {}) as { voice?: boolean };
  if (!payloadPeek.voice) {
    await runStep(job, "timeline-built", async () => {
      const assembled = await assembleTimeline(job.projectId);
      await attachBookendVoice(job.projectId, assembled);
      const saved = await saveTimeline(job.projectId, assembled.timeline, "script");
      return {
        value: assembled,
        summary: { version: saved.version, warnings: assembled.warnings.length },
        snapshot: timelineStats(saved.version, assembled.timeline),
      };
    });
  } else {
    // The progress bar reports `timeline-built` either way, so a run that
    // deliberately left the timeline alone records that rather than a hole the
    // history page would show as a step that never happened. The voice job
    // queued below rebuilds it.
    await runStep(job, "timeline-built", async () => ({ value: null, skipped: true }));
  }
  await report("timeline-built", 0.95);

  // Follow-on work is queued rather than done here, so each step is its own job
  // with its own progress and its own failure. A voice run that fails should
  // not make the rewrite that succeeded look like it did not happen.
  // No `tighten` here any more. Cutting after a rewrite wrote the script for
  // material the cut then removed, and once auto-cut began queuing its own
  // rewrite it also generated the script twice. Tightening now starts with the
  // cut and ends with the rewrite, which is the order that makes sense.
  const payload = (job.payload ?? {}) as { voice?: boolean; voiceId?: string };
  const queued: string[] = [];
  if (payload.voice) {
    await jobQueue.enqueue({
      projectId: job.projectId,
      type: "voice",
      payload: { voiceId: payload.voiceId } as Prisma.InputJsonValue,
    });
    queued.push("generating the voice");
  }

  if (queued.length === 0) {
    await prisma.project.update({ where: { id: job.projectId }, data: { status: "ready" } });
    await report("ready", 1);
    return `The script was rewritten into ${edl.scenes.length} lines. Generate the voice again to hear it.`;
  }

  await report("script-generated", 0.7);
  return `Rewritten into ${edl.scenes.length} lines. Now ${queued.join(" and ")}.`;
}

/**
 * Re-synthesises narration after a script edit and rebuilds the timeline. Only
 * scenes whose text actually changed hit the provider.
 */
/**
 * Describes a part-finished voice run.
 *
 * Clips are stored as they are made, so a failure two thirds of the way through
 * still leaves two thirds of the narration in the timeline. Reporting that as
 * "narration was not generated" contradicts what the user can plainly see in
 * the voice lane, and hides the fact that retrying only costs the remainder.
 */
async function voiceFailureNote(projectId: string, wanted: number, error: unknown): Promise<string> {
  const made = await prisma.voiceAsset.count({ where: { projectId } }).catch(() => 0);
  const reason = (error as Error).message;
  if (made === 0) {
    return `Narration was not generated: ${reason}. The recording's own audio is still in place.`;
  }
  return `Narration is incomplete — ${made} of ${wanted} lines were generated: ${reason}. Generating again picks up where it stopped.`;
}

export async function runVoicePipeline(job: Job, report: ReportProgress): Promise<string | null> {
  const storage = createStorage();
  const settings = await resolveProviderSettings(job.projectId);
  const providers = createProviders(settings);

  // `sections` has been in the request contract since before this pipeline was
  // written, and was ignored: every request voiced everything. Honouring it is
  // what lets a card be re-voiced without paying to redo the whole script.
  const payload = (job.payload ?? {}) as { voiceId?: string; sections?: ("head" | "body" | "end")[] };
  const wants = payload.sections?.length ? payload.sections : (["head", "body", "end"] as const);
  const voiceId = payload.voiceId?.trim() || defaultVoiceId(settings);

  const scenes = wants.includes("body")
    ? await prisma.scene.findMany({
        where: { projectId: job.projectId, scriptRef: { isCurrent: true } },
        orderBy: { index: "asc" },
      })
    : [];

  // The bookends are not in that query and never could be: their words live on
  // the timeline, written in the properties panel, not in a Scene row belonging
  // to the current script. Reading them here is what makes "generate voice"
  // cover the HEAD and END cards, which it has always looked like it did.
  const stored = await prisma.timeline.findUnique({ where: { projectId: job.projectId } });
  const parsed = stored ? safeValidateTimeline(stored.data) : null;
  const cards =
    parsed?.success === true
      ? (["head", "end"] as const)
          .filter((which) => wants.includes(which))
          .map((which) => ({ which, section: parsed.data.sections[which] }))
          .filter((entry) => entry.section?.enabled && (entry.section.script ?? "").trim().length > 0)
          .map((entry) => ({
            which: entry.which,
            script: entry.section!.script ?? "",
            voiceId: entry.section!.voiceId,
          }))
      : [];

  // As in the main pipeline, a provider failure here must not cost the project.
  // Everything else is already stored and the timeline still renders using the
  // recording's own audio; marking the project failed would strand a draft that
  // is entirely usable, over an optional step the user can simply retry.
  let note: string | null = null;
  try {
    // Recorded under the same name the process pipeline uses, so re-voicing a
    // project reads as a second run of `voice-generated` rather than as an
    // unrelated event.
    await runStep(job, "voice-generated", async () => {
      const made = await synthesiseVoice(
        job.projectId,
        scenes.map((scene) => ({ id: scene.id, script: scene.script })),
        voiceId,
        providers.voice,
        storage,
        async (done, total) => report("voice-generated", 0.8 * (done / Math.max(1, total))),
        job.id,
      );
      // The bookends, in the same step. They are narration like any other, and
      // recording them separately would say they were a different kind of work.
      const bookends = await synthesiseBookendVoice(job.projectId, cards, voiceId, providers.voice, storage, job.id);

      const wanted = scenes.filter((scene) => scene.script.trim().length > 0).length + cards.length;
      return {
        value: made,
        summary: {
          made: made.length + bookends.length,
          wanted,
          voiceId,
          bookends: bookends.length,
          // A provider that rate-limits part-way leaves some clips and not all,
          // and the count is the only honest signal that it degraded.
          degraded: made.length < wanted,
          totalSeconds:
            made.reduce((total, clip) => total + clip.duration, 0) +
            bookends.reduce((total, clip) => total + clip.duration, 0),
        },
        // No snapshot, for the same reason as the process pipeline: a clip list
        // without its per-scene text is not something any differ can read.
      };
    });
  } catch (error) {
    note = await voiceFailureNote(job.projectId, scenes.length, error);
    console.warn(`[pipeline] ${job.projectId} ${note}`);
  }

  await runStep(job, "timeline-built", async () => {
    const assembled = await assembleTimeline(job.projectId);
    await attachBookendVoice(job.projectId, assembled);
    const saved = await saveTimeline(job.projectId, assembled.timeline, "voice");
    return {
      value: assembled,
      summary: { version: saved.version, warnings: assembled.warnings.length },
      snapshot: timelineStats(saved.version, assembled.timeline),
    };
  });
  await report("timeline-built", 0.95);

  await prisma.project.update({ where: { id: job.projectId }, data: { status: "ready" } });
  await report("ready", 1);
  return note;
}

/**
 * The editor's copy of the recording: fixed frame rate, 1080p at most.
 *
 * Cosmetic in the sense that the render never touches it, so a failure here
 * must not stop the pipeline — the editor simply falls back to the source, as
 * it did before proxies existed.
 */
/**
 * Books a script call against whichever model actually answered.
 *
 * A provider that reports no usage — the mock, or one whose SDK stops returning
 * it — records nothing rather than a guess. An absent line in the ledger is
 * honest; an invented one is not.
 */
async function recordScriptUsage(
  projectId: string,
  providerName: string,
  usage: { model?: string; inputTokens?: number; outputTokens?: number } | undefined,
  operation: UsageOperation = "script_generation",
  jobId?: string,
): Promise<void> {
  const input = usage?.inputTokens ?? 0;
  const output = usage?.outputTokens ?? 0;
  if (input + output === 0) return;

  await recordUsage(projectId, {
    provider: providerName === "anthropic" ? "anthropic" : "openai",
    kind: "script",
    operation,
    jobId,
    model: usage?.model,
    quantity: input + output,
    unit: "tokens",
    inputTokens: input,
    outputTokens: output,
  });
}

/** Defaults for the editor's proxy, overridable per deployment. */
const previewWidth = () => Number(process.env.PREVIEW_WIDTH) || previewTiers[defaultPreviewQuality].width;
const previewFps = () => Number(process.env.PREVIEW_FPS) || previewTiers[defaultPreviewQuality].fps;
const previewCrf = () => Number(process.env.PREVIEW_CRF) || 23;

/**
 * Returns what was built, or null if it could not be.
 *
 * The return value exists only so `proxy-built` can describe the file it
 * recorded. Every caller is still free to ignore it, and a failure is still a
 * warning rather than a throw — a preview the editor can fall back from must
 * not fail the job that asked for it.
 */
async function buildProxy(
  projectId: string,
  sourcePath: string,
  storage: ReturnType<typeof createStorage>,
  timelineFps: number,
  width = previewWidth(),
): Promise<{ width: number; height: number; durationSeconds: number; sizeBytes: number } | null> {
  try {
    const proxy = await storage.reserve(`proxy-${width}.mp4`, "proxy");
    // Capped by the timeline's rate: a preview may show fewer frames than the
    // render, never invent ones the master does not have.
    await transcodeProxy(sourcePath, proxy.path, {
      fps: Math.min(previewFps(), timelineFps),
      maxWidth: width,
      crf: previewCrf(),
    });
    const probed = await probeMedia(proxy.path);
    // Built from the proxy, not the source: it is already the right size and a
    // fixed cadence, so sampling it is far cheaper and lands on real frames.
    // Only the default tier feeds it — the sheet is the same picture whichever
    // resolution it was sampled from.
    if (width === previewWidth()) await buildStrip(projectId, proxy.path, storage, probed.durationSeconds);

    // After the filmstrip, which reads the file this wrote: committing first
    // would be correct too, but this way both reads are of the local copy.
    const storedProxy = await proxy.commit();

    await prisma.videoAsset.deleteMany({ where: { projectId, kind: "proxy", width: probed.width } });
    await prisma.videoAsset.create({
      data: {
        projectId,
        key: proxy.key,
        filename: `proxy-${width}.mp4`,
        mimeType: "video/mp4",
        sizeBytes: BigInt(storedProxy.sizeBytes),
        durationSeconds: probed.durationSeconds,
        width: probed.width,
        height: probed.height,
        kind: "proxy",
      },
    });

    return {
      width: probed.width ?? width,
      height: probed.height ?? 0,
      durationSeconds: probed.durationSeconds,
      sizeBytes: storedProxy.sizeBytes,
    };
  } catch (error) {
    console.warn(`[pipeline] could not build a preview proxy: ${(error as Error).message}`);
    return null;
  }
}

/** Containers a Mac opens as they are; anything else gets an MP4 to download. */
const OPENS_EVERYWHERE = new Set(["mp4", "m4v", "mov"]);

/**
 * Whether a recording needs an MP4 beside it to be downloadable. The
 * extension's WebM does: QuickTime cannot open it, and a browser recorder
 * writes no duration, so even players that can read it cannot seek it.
 */
export function needsOpenableCopy(filename: string): boolean {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  return !filename.includes(".") || !OPENS_EVERYWHERE.has(extension);
}

/**
 * The recording as an MP4, for "Download raw recording", named after the
 * project. Any older copy goes first, so a recording replaced by an MP4 never
 * downloads as the one before it. A failure is a warning: the source is still
 * there to download.
 */
export async function buildOpenableCopy(
  projectId: string,
  projectName: string,
  source: { filename: string },
  sourcePath: string,
  storage: ReturnType<typeof createStorage>,
): Promise<void> {
  try {
    await prisma.videoAsset.deleteMany({ where: { projectId, kind: "original" } });
    if (!needsOpenableCopy(source.filename)) return;

    const filename = downloadFilename(`${projectName} raw recording`, "mp4");
    const copy = await storage.reserve(filename, "original");
    await transcodeToMp4(sourcePath, copy.path);
    const probed = await probeMedia(copy.path);
    const stored = await copy.commit();
    await prisma.videoAsset.create({
      data: {
        projectId,
        key: copy.key,
        filename,
        mimeType: "video/mp4",
        sizeBytes: BigInt(stored.sizeBytes),
        durationSeconds: probed.durationSeconds,
        width: probed.width,
        height: probed.height,
        kind: "original",
      },
    });
  } catch (error) {
    console.warn(`[pipeline] could not make an MP4 of the recording: ${(error as Error).message}`);
  }
}

async function buildStrip(
  projectId: string,
  videoPath: string,
  storage: ReturnType<typeof createStorage>,
  durationSeconds: number,
): Promise<void> {
  try {
    const strip = await storage.reserve("filmstrip.jpg", "filmstrip");
    await buildFilmstrip(videoPath, strip.path, durationSeconds);
    const probed = await probeMedia(strip.path);
    const storedStrip = await strip.commit();

    await prisma.videoAsset.deleteMany({ where: { projectId, kind: "filmstrip" } });
    await prisma.videoAsset.create({
      data: {
        projectId,
        key: strip.key,
        filename: "filmstrip.jpg",
        mimeType: "image/jpeg",
        sizeBytes: BigInt(storedStrip.sizeBytes),
        // The sheet's own pixel size is what the editor divides into cells.
        width: probed.width,
        height: probed.height,
        kind: "filmstrip",
      },
    });
  } catch (error) {
    console.warn(`[pipeline] could not build a filmstrip: ${(error as Error).message}`);
  }
}

/**
 * The project's thumbnail, taken from its title card.
 *
 * The list used to show a frame grabbed from the recording, so every project
 * was represented by whatever happened to be on screen a second and a half in.
 * This shows the card someone designed — and only when there is one: a project
 * with no HEAD card keeps the frame of footage, which is still better than a
 * blank tile.
 *
 * Never fatal. A thumbnail is cosmetic, and a browser that will not start is
 * not a reason to fail an upload that has otherwise succeeded.
 */
/**
 * Re-photographs the title card, after the timeline has been edited.
 *
 * The timeline is read here rather than carried in the payload, and that is
 * the whole of the debounce: the editor autosaves, so a minute of typing
 * enqueues several of these, and each one renders whatever the card looks like
 * when it runs. Intermediate saves collapse into the latest state instead of
 * producing a queue of stale photographs.
 *
 * Never fatal, like the capture during processing. A thumbnail is cosmetic and
 * a browser that will not start is not a reason to fail anything.
 */
export async function runThumbnailPipeline(job: Job, report: ReportProgress): Promise<string | null> {
  const stored = await prisma.timeline.findUnique({ where: { projectId: job.projectId } });
  const parsed = stored ? safeValidateTimeline(stored.data) : null;

  // A timeline that does not validate is not a reason to fail a cosmetic job;
  // whatever wrote it is the thing with the problem.
  if (parsed?.success !== true) {
    await report("ready", 1);
    return null;
  }

  await captureCardThumbnail(job.projectId, parsed.data, createStorage());
  await report("ready", 1);
  return null;
}

export async function captureCardThumbnail(
  projectId: string,
  timeline: Timeline,
  storage: ReturnType<typeof createStorage>,
): Promise<void> {
  if (!timeline.sections.head?.enabled) return;

  const assets = await startAssetServer(storage);
  try {
    const thumb = await storage.reserve("card.jpg", "thumb");
    await renderTimelineStill({
      timeline,
      assetBaseUrl: assets.baseUrl,
      outputPath: thumb.path,
    });
    const storedCard = await thumb.commit();

    /**
     * The one it replaces, taken out of storage rather than only out of the
     * table.
     *
     * Every capture gets a fresh key — `buildAssetKey` puts a uuid in it — so
     * the new thumbnail cannot be served from a browser cache of the old one.
     * The cost of that is an orphan per capture, which did not matter while
     * this ran once per project and does now that it runs on every edit.
     *
     * Read before the row is deleted, removed after the new row is written: an
     * orphaned file is untidy, but a row pointing at a file that has been
     * deleted is a broken image on the dashboard.
     */
    const previous = await prisma.videoAsset.findMany({
      where: { projectId, kind: "thumbnail" },
      select: { key: true },
    });

    await prisma.videoAsset.deleteMany({ where: { projectId, kind: "thumbnail" } });
    await prisma.videoAsset.create({
      data: {
        projectId,
        key: thumb.key,
        filename: "card.jpg",
        mimeType: "image/jpeg",
        sizeBytes: BigInt(storedCard.sizeBytes),
        kind: "thumbnail",
      },
    });

    for (const old of previous) {
      if (old.key === thumb.key) continue;
      // Swallowed: the new thumbnail is already live and a file we failed to
      // tidy away is not worth failing a cosmetic job over.
      await storage.delete(old.key).catch((error: Error) => {
        console.warn(`[pipeline] could not remove the previous thumbnail ${old.key}: ${error.message}`);
      });
    }
  } catch (error) {
    console.warn(`[pipeline] could not render a card thumbnail: ${(error as Error).message}`);
  } finally {
    await assets.close();
  }
}

async function captureThumbnail(
  projectId: string,
  sourcePath: string,
  storage: ReturnType<typeof createStorage>,
  duration: number,
): Promise<void> {
  try {
    const thumb = await storage.reserve("thumbnail.jpg", "thumb");
    await extractThumbnail(sourcePath, thumb.path, Math.min(1.5, duration / 2));
    const storedThumb = await thumb.commit();
    await prisma.videoAsset.deleteMany({ where: { projectId, kind: "thumbnail" } });
    await prisma.videoAsset.create({
      data: {
        projectId,
        key: thumb.key,
        filename: "thumbnail.jpg",
        mimeType: "image/jpeg",
        sizeBytes: BigInt(storedThumb.sizeBytes),
        kind: "thumbnail",
      },
    });
  } catch (error) {
    // A missing thumbnail is cosmetic; it must never fail the pipeline.
    console.warn(`[pipeline] could not extract a thumbnail: ${(error as Error).message}`);
  }
}
