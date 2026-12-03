import { prisma, readBrandKit, resolveProviderSettings, type Job, type Prisma } from "@veyso/database";
import { writeFile } from "node:fs/promises";
import { createStorage, extractThumbnail } from "@veyso/media";
import {
  briefTextSlots,
  filmSecondsFor,
  buildLaunchNarrationPrompt,
  buildLaunchPagePrompt,
  launchProductFor,
  launchBriefSystemPrompt,
  launchNarrationSystemPrompt,
  launchPageSystemPrompt,
  launchWordBudget,
  narrationModelId,
  type LaunchJobResult,
  launchJobPayloadSchema,
  launchPageSeconds,
  launchSectionFramesFrom,
  launchTemplates,
  pickLaunchTemplate,
  type LaunchLogo,
  type LaunchTemplate,
  screenWordLength,
  sectionBeats,
  type ScreenWord,
  spokenText,
  type VoiceTimeline,
  withSiteFont,
} from "@veyso/core";
import { AnthropicLaunchProvider, ElevenLabsVoiceProvider, type OnLaunchUsage } from "@veyso/providers";
import {
  makeCancelSignal,
  probeGeneratedPage,
  renderGeneratedPage,
  renderLaunchBrief,
  startAssetServer,
} from "@veyso/renderer";
import { inlineFontFaces } from "@veyso/remotion/fonts-inline";
import { Cancelled, isCancellation } from "./cancelled.js";
import { recordUsage } from "./persist.js";
import { adoptLegacyJob, finishVersion } from "./versions.js";
import { withHeartbeat } from "./heartbeat.js";
import { speakLaunchScript } from "./launch-voice.js";

/**
 * The launch video a new account is given.
 *
 * Two tiers, and the second is the point. The first asks a model to write a
 * complete motion graphic as a web page — rich, bespoke, and occasionally it
 * does not land. The second asks for the words alone and draws them with
 * Veyso's own compositions — modest, and very nearly always lands.
 *
 * A signup that ends with no video is the outcome worth engineering against,
 * so the fallback is not a nicety. It is what makes the ambitious path safe to
 * attempt at all.
 *
 * Nobody is waiting on this. It runs after onboarding has already moved on,
 * which is what lets it take the ten minutes it takes.
 */

type Report = (step: string, progress: number) => Promise<boolean>;

function templateFor(id: string | undefined): LaunchTemplate {
  return (id ? launchTemplates.find((one) => one.id === id) : undefined) ?? pickLaunchTemplate();
}

/** How often a launch job says it is still alive while no step reports progress. */
export const LAUNCH_HEARTBEAT_MS = 60_000;

/**
 * The launch film, with a heartbeat.
 *
 * A launch job runs once (`maxAttempts: 1`), and the API declares a version
 * dead when its job has been quiet past the stale window (fifteen minutes).
 * Writing a page can take that long between two progress reports — several
 * model attempts, each swept — so a live film could be cancelled under the
 * customer. Every minute the last step and progress are reported again, which
 * refreshes the job's `lockedAt`. Stopped on every way out, success or not,
 * and after forty-five minutes regardless (`HEARTBEAT_MAX_MS`), so a wedged
 * film goes quiet and the stale check can settle its version.
 *
 * `report` never throws (the worker swallows a failed progress write), and a
 * heartbeat after the job was cancelled is a no-op write that answers false;
 * nothing is done with the answer here — the render's own progress reports are
 * what stop a cancelled render — and any rejection is caught regardless.
 */
export async function runLaunchPipeline(job: Job, report: Report): Promise<string | null> {
  return withHeartbeat(report, LAUNCH_HEARTBEAT_MS, (tracked) => makeLaunchFilm(job, tracked));
}

async function makeLaunchFilm(job: Job, report: Report): Promise<string | null> {
  const payload = launchJobPayloadSchema.parse(job.payload ?? {});
  // Absent for a job queued before versions existed; such a job is given a
  // version when its film lands.
  const version = await prisma.launchVersion.findUnique({ where: { jobId: job.id } });
  const logo = payload.logo as LaunchLogo;

  const product = launchProductFor(payload);

  const apiKey = process.env.ANTHROPIC_API_KEY ?? "";
  const provider = new AnthropicLaunchProvider(apiKey);

  const storage = createStorage();
  const output = await storage.reserve(`launch-${job.projectId}.mp4`, "renders");

  await report("writing", 0.03);
  const kit = await readBrandKit();

  /**
   * What the model calls cost, written to the usage ledger.
   *
   * The launch job used to record nothing, so a launch card always read "—"
   * for spend. Every call reports its tokens as its response arrives — a page
   * the sweep rejects or a brief that does not validate was still billed — and
   * the writes are awaited before the job ends.
   */
  const usageWrites: Promise<void>[] = [];
  const onUsage: OnLaunchUsage = (usage) => {
    const inputTokens = usage.inputTokens ?? 0;
    const outputTokens = usage.outputTokens ?? 0;
    usageWrites.push(
      recordUsage(job.projectId, {
        provider: "anthropic",
        kind: "script",
        operation: "script_generation",
        jobId: job.id,
        model: usage.model,
        quantity: inputTokens + outputTokens,
        unit: "tokens",
        inputTokens,
        outputTokens,
      }),
    );
  };

  /**
   * A chat message, turned into the words and directions for this version.
   *
   * Made before the look is settled, because the customer may have asked for
   * a different one. It starts from the version it revises — its look, its
   * script, its directions — so versions build on each other rather than each
   * starting again from the website. A refusal or an unreadable answer fails
   * the job: making a film that ignores what was asked is worse than saying it
   * could not be done.
   */
  // In the website's own typeface, when it gave one we can draw.
  const lookAsked = withSiteFont(templateFor(payload.templateId), payload.siteFont);
  const revision = payload.message
    ? await provider
        .writeLaunchRevision({
          product,
          template: lookAsked,
          logo,
          fonts: [],
          brand: payload.colors,
          direction: payload.direction,
          seconds: payload.seconds ?? lookAsked.seconds ?? launchPageSeconds,
          modelId: narrationModelId(),
          currentScript: payload.baseScript ?? "",
          message: payload.message,
          templateIds: launchTemplates.map((one) => one.id),
          onUsage,
        })
        .catch(async (error: unknown) => {
          // Its tokens were spent whether or not the answer was usable, and the
          // next version's quote is read from this job's usage.
          await Promise.all(usageWrites);
          throw error;
        })
    : null;
  if (revision && version) {
    await prisma.launchVersion.update({ where: { id: version.id }, data: { summary: revision.reply } });
  }

  const template = revision?.templateId ? withSiteFont(templateFor(revision.templateId), payload.siteFont) : lookAsked;
  // What the picture is drawn to: the revision's complete directions for a chat
  // message, otherwise whatever the version being remade carried.
  const direction = (payload.message ? revision?.direction : payload.direction) || undefined;

  /**
   * The faces the page is allowed to use, as bytes.
   *
   * Built once and used by the generation, the probe and the render, so all
   * three see exactly the same typefaces. A probe that swept a page with
   * different fonts loaded would be checking a different page.
   */
  const fontFaceCss = inlineFontFaces(Object.values(template.fonts), [400, 500, 700]);

  /**
   * The template's own length, where it has an opinion.
   *
   * What somebody asked for, then what the look wants, then the default.
   * Most looks are fifty-second films and one or two are not — a sparse,
   * premium teaser is a different form, and stretching it does not make it
   * grander. The same number has to reach the prompt, the sweep and the render
   * or they are checking different films.
   */
  const seconds = payload.seconds ?? template.seconds ?? launchPageSeconds;

  const promptInput = { product, template, logo, fonts: [] as string[], seconds, brand: payload.colors };

  /**
   * The voice, made before the picture.
   *
   * Deliberately first and deliberately not fatal. Narration is a few seconds
   * of work against ten minutes of rendering, so discovering here that no
   * ElevenLabs key is configured costs nothing — whereas finding out after the
   * render would mean either a silent film or doing the render twice.
   *
   * A film with no voice is a worse film and still a film. A launch video that
   * fails because the narrator was unavailable is not.
   */
  const narration = await narrate({
    projectId: job.projectId,
    jobId: job.id,
    onUsage,
    voiceId: kit.voiceId,
    storage,
    seconds,
    promptInput,
    provider,
    script: revision?.script ?? payload.script,
  });
  /**
   * The film's length, now that the voice's is known: the look's, or longer
   * when the voice runs past it. One number for the prompt, the probe and the
   * render, as before — they must all be checking the same film.
   */
  const filmSeconds = filmSecondsFor(seconds, narration.voiced ? narration.timeline : null);
  const timeline = narration.voiced ? (narration.timeline ?? undefined) : undefined;
  const beats = timeline ? sectionBeats(timeline, filmSeconds) : null;
  let note: string | null = null;

  /**
   * What this run made that is worth showing, written as it becomes known.
   *
   * The script and the prompts are on the page so somebody can edit the one
   * and check the other. Written step by step rather than once at the end, so
   * a run that fails at the render still shows what it was going to say.
   */
  const result: LaunchJobResult = {
    narration: narration.script
      ? {
          script: narration.script,
          edited: narration.edited,
          budget: narration.budget,
          modelId: narration.modelId,
          timeline: narration.voiced ? narration.timeline : null,
        }
      : null,
    silentBecause: narration.voiced ? null : narration.silentBecause,
    prompts: { narration: narration.prompt, page: null, brief: null },
    // Recorded before anything else can fail, so the next version starts
    // from the directions and look this one was actually made with.
    direction: direction ?? null,
    templateId: template.id,
  };
  const record = () =>
    prisma.job
      .update({ where: { id: job.id }, data: { result: result as unknown as Prisma.InputJsonValue } })
      .catch((error: unknown) =>
        console.warn(`[launch] ${job.projectId} could not record: ${(error as Error).message}`),
      );
  await record();

  // The picture follows the voice. Only a voice that will actually be heard:
  // telling the page to illustrate words nobody speaks would be a film built
  // around a soundtrack it does not have.
  const filmInput = {
    ...promptInput,
    seconds: filmSeconds,
    direction,
    // Without its `[1s]` pauses: they are the voice's, and a page told about
    // them could draw one as words on screen.
    narration: narration.voiced && narration.script ? spokenText(narration.script) : undefined,
    timeline,
  };

  await report("writing", 0.02);

  /**
   * Cancelling has to reach the encoder.
   *
   * `report` already answers whether the job is still wanted, so noticing a
   * cancellation costs nothing extra — but noticing is not enough on its own.
   * Remotion tears its browser down when the signal fires rather than running
   * to the end and discarding the result, which for fifteen hundred frames is
   * the difference between cancelling a render and waiting for one.
   */
  const { cancelSignal, cancel } = makeCancelSignal();
  const onRenderProgress = (base: number, span: number) => (progress: number) =>
    void report("rendering", base + progress * span).then((wanted) => {
      if (!wanted) cancel();
    });

  /**
   * Serving the narration to the browser that draws the film.
   *
   * The renderer runs a headless browser, and a file path is no use to it —
   * the same local asset server the project renderer already uses answers
   * `/assets/<key>` over HTTP for exactly this.
   */
  const assets = narration.key ? await startAssetServer(storage) : null;
  const narrationUrl = assets && narration.key ? `${assets.baseUrl}/${narration.key}` : undefined;

  let rendered: { durationSeconds: number };
  /** What the picture was drawn from, kept with the version so a language can translate its words. */
  let drawnFrom: {
    kind: "page" | "brief";
    content: string;
    screenCharacters: number;
    screenTexts: ScreenWord[] | null;
  } | null = null;
  /**
   * The words the last page to pass its sweep showed, read off the screen.
   * That page is the one kept: the writer returns as soon as one passes (with
   * the logo set in, which shows no words).
   */
  let seenOnScreen: ScreenWord[] = [];
  try {
    result.prompts.page = { system: launchPageSystemPrompt(), user: buildLaunchPagePrompt(filmInput) };
    await record();

    const page = await provider.writeLaunchPage({
      ...filmInput,
      onUsage,
      /**
       * The page is swept before it is rendered. Static rules cannot see a
       * fault that only appears when a particular moment is asked for, and
       * the first thing to ask would otherwise be the render itself.
       */
      verify: async (html) => {
        const probe = await probeGeneratedPage({
          html,
          fontFaceCss,
          durationInSeconds: filmSeconds,
          collectTexts: true,
        });
        if (probe.ok) {
          seenOnScreen = probe.texts;
          return [];
        }
        return [
          {
            rule: "runtime",
            reason: `The page throws while drawing: ${probe.failure}. Every moment from 0 to ${filmSeconds} seconds must draw without error.`,
          },
        ];
      },
      onAttempt: ({ attempt, stopReason, problems }) => {
        console.info(
          `[launch] ${job.projectId} attempt ${attempt}: stop=${stopReason} ${problems.length ? problems.map((one) => one.rule).join(",") : "valid"}`,
        );
      },
    });

    if (page.attempts > 1) note = "The first draft needed a correction.";

    await report("rendering", 0.45);
    const screenTexts = seenOnScreen;
    drawnFrom = {
      kind: "page",
      content: page.html,
      screenCharacters: screenTexts.reduce((sum, word) => sum + screenWordLength(word.text), 0),
      screenTexts,
    };
    rendered = await renderGeneratedPage({
      html: page.html,
      fontFaceCss,
      durationInSeconds: filmSeconds,
      outputPath: output.path,
      narrationUrl,
      cancelSignal,
      onProgress: onRenderProgress(0.45, 0.5),
    });
  } catch (error) {
    // Cancelling is not failing, and must not quietly become a fallback film
    // that nobody is waiting for any more.
    if (isCancellation(error)) throw new Cancelled();

    /**
     * The drop to the second tier.
     *
     * Deliberately catching everything. Whatever went wrong with the page —
     * a refusal, a truncation twice over, a fault the sweep found, a bad
     * response — the answer is the same and the customer should not be able
     * to tell which it was.
     */
    const why = error instanceof Error ? error.message : String(error);
    console.warn(`[launch] ${job.projectId} falling back to a brief: ${why}`);
    note = "Made from the standard template.";

    await report("writing", 0.5);
    result.prompts.brief = { system: launchBriefSystemPrompt, user: buildLaunchPagePrompt(filmInput) };
    await record();
    const brief = await provider.writeLaunchBrief({ ...filmInput, onUsage });

    await report("rendering", 0.6);
    drawnFrom = {
      kind: "brief",
      content: JSON.stringify(brief),
      screenCharacters: briefTextSlots(brief).reduce((sum, slot) => sum + [...slot.english].length, 0),
      screenTexts: null,
    };
    rendered = await renderLaunchBrief({
      brief,
      outputPath: output.path,
      narrationUrl,
      sections: beats ? launchSectionFramesFrom(beats) : undefined,
      cancelSignal,
      onProgress: onRenderProgress(0.6, 0.35),
    });
  }

  const landed = await landLaunchVideo({
    projectId: job.projectId,
    name: payload.name,
    output,
    durationSeconds: rendered.durationSeconds,
  });
  // Every usage row of this job is written before the version is marked ready.
  await Promise.all(usageWrites);

  /**
   * A job queued before versions existed has none. It gets one now — the next
   * number, made and then finished like any other — so the film it made shows
   * on the studio page rather than leaving a project with a film and no
   * version. Such a job can never be a revision.
   */
  if (!version) await adoptLegacyJob({ jobId: job.id, projectId: job.projectId });
  const page = drawnFrom ? await keepPage(storage, job.projectId, drawnFrom) : null;
  await finishVersion({
    jobId: job.id,
    key: landed.key,
    thumbnailKey: landed.thumbnailKey,
    durationSeconds: rendered.durationSeconds,
    script: narration.script,
    page: page
      ? {
          key: page,
          kind: drawnFrom!.kind,
          templateId: template.id,
          screenCharacters: drawnFrom!.screenCharacters,
          screenTexts: drawnFrom!.screenTexts,
        }
      : null,
  });

  await assets?.close();
  await report("done", 1);
  return note ?? (narration.voiced ? null : `Made without narration — ${narration.silentBecause}.`);
}

/** What became of the voice-over. */
interface Narrated {
  /** The stored audio, when there is any. */
  key: string | null;
  voiced: boolean;
  /** The words, when any were written or given — even if they were never spoken. */
  script: string | null;
  edited: boolean;
  budget: number;
  modelId: string;
  /** What the model was asked, when the model wrote it. */
  prompt: { system: string; user: string } | null;
  silentBecause: string;
  /** When each line is spoken, when the voice could be measured. */
  timeline: VoiceTimeline | null;
}

/**
 * Writes the voice over, speaks it, and stores it.
 *
 * Never throws, and that is the point: narration is an improvement to a launch
 * video, not a precondition for one. No ElevenLabs key, a refused synthesis, a
 * voice id that no longer exists — all of them end with a silent film rather
 * than no film. What happened is reported rather than collapsed to null, so
 * the page can say why a film is silent and still show a script somebody
 * wrote.
 *
 * A script somebody wrote is spoken as written. Rewriting it to a word budget
 * would undo the edit; the page shows the budget beside the box instead.
 */
async function narrate({
  projectId,
  jobId,
  onUsage,
  voiceId,
  storage,
  seconds,
  promptInput,
  provider,
  script: given,
}: {
  projectId: string;
  /** The launch job, so what the voice-over costs is filed against it. */
  jobId: string;
  /** Where the narration call reports its tokens. */
  onUsage: OnLaunchUsage;
  /** The kit's narrator, when it has one. */
  voiceId?: string;
  storage: ReturnType<typeof createStorage>;
  seconds: number;
  promptInput: Omit<Parameters<AnthropicLaunchProvider["writeLaunchNarration"]>[0], "seconds" | "modelId">;
  provider: AnthropicLaunchProvider;
  /** An edited script, to read instead of writing one. */
  script?: string;
}): Promise<Narrated> {
  const modelId = narrationModelId();
  const budget = launchWordBudget(seconds, modelId);
  const outcome: Narrated = {
    key: null,
    voiced: false,
    script: given?.trim() || null,
    edited: Boolean(given?.trim()),
    budget,
    modelId,
    prompt: null,
    silentBecause: "the voice-over could not be made",
    timeline: null,
  };

  try {
    const settings = await resolveProviderSettings();
    const apiKey = settings.elevenLabsApiKey?.trim();
    if (!apiKey) {
      console.info(`[launch] ${projectId} has no voice provider; the film will be silent`);
      outcome.silentBecause = "no voice provider is configured";
      return outcome;
    }

    if (!outcome.script) {
      outcome.prompt = {
        system: launchNarrationSystemPrompt(budget),
        user: buildLaunchNarrationPrompt(promptInput, budget),
      };
      outcome.script = (await provider.writeLaunchNarration({ ...promptInput, seconds, modelId, onUsage })).script;
    }

    /**
     * The workspace's narrator first.
     *
     * Chosen on the brand kit, which is where the tone lives — a narrator is
     * part of how a company sounds. The deployment-wide setting stays as the
     * fallback, which is what a self-hosted install with one kit has always
     * used and what an account that has not chosen still gets.
     */
    const voice = new ElevenLabsVoiceProvider(
      apiKey,
      voiceId || settings.elevenLabsVoiceId?.trim() || undefined,
      modelId,
    );
    const spoken = await speakLaunchScript(
      voice,
      outcome.script,
      modelId,
      voiceId || settings.elevenLabsVoiceId?.trim() || undefined,
      projectId,
    );
    outcome.timeline = spoken.timeline;
    // Billed per character spoken, the way project narration is recorded.
    await recordUsage(projectId, {
      provider: "elevenlabs",
      kind: "voice",
      operation: "narration",
      jobId,
      model: voiceId || settings.elevenLabsVoiceId?.trim() || undefined,
      quantity: outcome.script.length,
      unit: "characters",
    });

    const reserved = await storage.reserve(`narration-${projectId}.${spoken.extension}`, "renders");
    await writeFile(reserved.path, spoken.audio);
    await reserved.commit();

    const words = spokenText(outcome.script).split(/\s+/).length;
    console.info(
      `[launch] ${projectId} narration: ${words} words on ${modelId}${outcome.edited ? " (edited)" : ""}${spoken.timeline ? "" : " (no timings)"}`,
    );
    return { ...outcome, key: reserved.key, voiced: true };
  } catch (error) {
    // Logged loudly, because a silent launch video is a thing somebody will
    // ask about and this is the only record of why.
    console.error(`[launch] ${projectId} could not be narrated: ${(error as Error).message}`);
    return outcome;
  }
}

/**
 * The finished file, attached to its project.
 *
 * Exported so the dev tool that renders a saved page lands it exactly as the
 * job does. Two code paths writing the same rows is how one of them quietly
 * stops matching the other, and this one decides whether a card can be
 * downloaded at all.
 */
/**
 * The page (or brief) a film's picture was drawn from, stored with it.
 *
 * Kept so a language can later translate the words on screen and draw the
 * same film again; without it a language can only change the voice. Never
 * fails the film: a page that could not be kept leaves that version voice
 * and subtitles only, which is what every version was before.
 */
async function keepPage(
  storage: ReturnType<typeof createStorage>,
  projectId: string,
  drawn: { kind: "page" | "brief"; content: string },
): Promise<string | null> {
  try {
    const bytes = new TextEncoder().encode(drawn.content);
    const contentType = drawn.kind === "page" ? "text/html; charset=utf-8" : "application/json";
    const filename = drawn.kind === "page" ? "launch-page.html" : "launch-brief.json";
    const stored = await storage.upload({ filename, source: bytes, contentType, prefix: "launch-pages" });
    await prisma.videoAsset.create({
      data: {
        projectId,
        key: stored.key,
        filename,
        mimeType: contentType,
        sizeBytes: BigInt(stored.sizeBytes),
        kind: "page",
      },
    });
    return stored.key;
  } catch (error) {
    console.warn(`[launch] ${projectId} could not keep the page: ${(error as Error).message}`);
    return null;
  }
}

export async function landLaunchVideo({
  projectId,
  name,
  output,
  durationSeconds,
}: {
  projectId: string;
  name: string;
  output: Awaited<ReturnType<ReturnType<typeof createStorage>["reserve"]>>;
  durationSeconds: number;
}): Promise<{ key: string; thumbnailKey: string | null }> {
  // Taken from the local file before it is published, while it is certainly
  // on disk. Without one the dashboard card had no frame to show.
  const thumbnail = await captureLaunchThumbnail(output.path, durationSeconds);

  // Publishes it. On object storage this is the upload, so nothing may name
  // the key before it returns — a video nobody can fetch is worse than none.
  const info = await output.commit();

  await prisma.$transaction(async (tx) => {
    await tx.videoAsset.create({
      data: {
        projectId,
        key: output.key,
        // The product's name, not the project's id: the key is already unique
        // and a downloads folder needs something readable.
        filename: `${name.replace(/[^\w.-]+/g, "-").replace(/^-|-$/g, "") || "launch"}-launch.mp4`,
        mimeType: "video/mp4",
        sizeBytes: BigInt(info.sizeBytes),
        durationSeconds,
        width: 1920,
        height: 1080,
        fps: 30,
        // What makes the card downloadable. The projects list includes
        // `render` assets for exactly this.
        kind: "render",
      },
    });

    // Each version keeps its own thumbnail; pruning a version removes it.
    if (thumbnail) {
      await tx.videoAsset.create({
        data: {
          projectId,
          key: thumbnail.key,
          filename: "thumbnail.jpg",
          mimeType: "image/jpeg",
          sizeBytes: BigInt(thumbnail.sizeBytes),
          kind: "thumbnail",
        },
      });
    }

    await tx.project.update({ where: { id: projectId }, data: { status: "completed" } });
  });

  return { key: output.key, thumbnailKey: thumbnail?.key ?? null };
}

/**
 * A frame from the finished film, for its card.
 *
 * A third of the way in rather than the opening frame: a launch film opens on
 * an animation that starts from nothing, so its first second is mostly empty.
 * Never fatal — a missing thumbnail is cosmetic, and the card shows the video
 * itself instead.
 */
async function captureLaunchThumbnail(
  videoPath: string,
  durationSeconds: number,
): Promise<{ key: string; sizeBytes: number } | null> {
  try {
    const thumb = await createStorage().reserve("thumbnail.jpg", "thumb");
    await extractThumbnail(videoPath, thumb.path, Math.max(0, durationSeconds / 3));
    const stored = await thumb.commit();
    return { key: thumb.key, sizeBytes: stored.sizeBytes };
  } catch (error) {
    console.warn(`[launch] could not take a thumbnail: ${(error as Error).message}`);
    return null;
  }
}
