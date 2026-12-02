import { prisma, readBrandKit } from "@veyso/database";
import { createStorage, sampleColours } from "@veyso/media";
import {
  NotFoundError,
  applyBrandToCard,
  brandBackground,
  brandBackgroundFor,
  isBrandConfigured,
  fillCardWords,
  paletteBackground,
  paletteForColours,
  generatedCardsSchema,
  safeValidateTimeline,
  snapFps,
  type Action,
  type Background,
  type BrandKit,
  type Frame,
  type Timeline,
  type TranscriptSegment,
} from "@veyso/core";
import {
  buildTimeline,
  clampThroughCuts,
  mapThroughCuts,
  defaultEnd,
  defaultHead,
  carryFocusEffects,
  placeBookendVoice,
  type BookendSpec,
  type BuildTimelineResult,
  type CutPlan,
  type VoiceClip,
  survivesCuts,
} from "@veyso/timeline";

/**
 * Rebuilds a project's timeline from whatever is currently in the database.
 *
 * Everything the user has already decided is carried forward: HEAD and END
 * configuration, transitions, caption styling, per-action focus overrides. Only
 * the parts derived from the pipeline — narration timing, captions, detected
 * actions — are regenerated. This is what makes "edit one line of script" a
 * cheap operation rather than a reset.
 */

/**
 * The backdrop a recording gets on its first build, drawn from its own colours.
 *
 * A screen recording played edge to edge reads as a raw capture; inset on a
 * backdrop it reads as a product shot. Choosing that backdrop from the palette
 * nearest the recording's own accent is what stops it looking like a stock
 * frame dropped behind someone else's footage.
 *
 * A mesh rather than a flat colour or a gradient, because a mesh is the one
 * background whose interest sits away from the middle — exactly where the
 * recording is about to be placed over it.
 *
 * Only ever consulted when there is nothing to carry forward. A background is a
 * decision someone may already have made, and this must never overwrite it.
 */
async function backdropFromRecording(assetKey: string, durationSeconds: number): Promise<Background | undefined> {
  try {
    const path = await createStorage().resolvePath(assetKey);
    const samples = await sampleColours(path, durationSeconds);
    if (samples.length === 0) return undefined;
    return paletteBackground("mesh", paletteForColours(samples));
  } catch {
    // A backdrop is a nicety; a recording that will not yield one still has to
    // produce a video, and the schema default is a perfectly good background.
    return undefined;
  }
}

/**
 * Four per cent of the width on every side.
 *
 * Enough that the backdrop reads as deliberate rather than as a stray border,
 * and little enough that the recording is still the subject — at 1920 it is 77
 * pixels, about the depth of a browser tab strip, which is the reference the
 * eye already has for "this is a window sitting on something".
 */
const RECORDING_FRAME: Frame = { enabled: true, padding: 0.04, radius: 20, shadow: "soft" };

export async function assembleTimeline(projectId: string): Promise<BuildTimelineResult> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      assets: true,
      transcript: { include: { segments: { orderBy: { index: "asc" } } } },
      scripts: { where: { isCurrent: true }, include: { scenes: { orderBy: { index: "asc" } } }, take: 1 },
      actions: { orderBy: { timestamp: "asc" } },
      voice: { include: { asset: true } },
      timeline: true,
    },
  });

  if (!project) throw new NotFoundError("Project");

  const original = project.assets.find((asset) => asset.kind === "source");
  if (!original) throw new NotFoundError("Source recording");

  // A cut is a list of ranges, not a second file.
  //
  // This used to point the timeline at an `edit` asset that ffmpeg had written
  // — which meant every cut cost a full re-encode of the master and could only
  // be undone by transcoding again. The composition now plays the original and
  // skips what is not kept, so the plan alone is enough. Projects cut under the
  // old scheme still have their `edit` file on disk; nothing reads it any more.
  const plan = readCutPlan(project.cutPlan);
  const source = original;
  const keeps = plan && plan.keeps.length > 0 ? plan.keeps : null;

  // Extracted during ingest, and absent when the recording is silent.
  const sourceAudio = project.assets.find((asset) => asset.kind === "audio");
  // Absent for projects ingested before proxies existed; the editor falls back
  // to the source, which is what it always used.
  const proxy = project.assets.find((asset) => asset.kind === "proxy");

  const previous = readPreviousTimeline(project.timeline?.data);
  const script = project.scripts[0];
  // Words the script pass wrote for the cards, if it offered any. A suggestion,
  // not a decision: `fillCardWords` refuses to overwrite anything already
  // written, so re-running the analysis re-titles a card nobody has touched and
  // leaves an edited one exactly as it is.
  const cards = generatedCardsSchema.safeParse(script?.cards ?? {}).data;
  // The deployment's brand kit: there is one workspace.
  const brand = await readBrandKit();
  // A scene that still has some of its material on screen survives a cut by
  // clamping: a line straddling a boundary has to be spoken somewhere, and the
  // edge of the nearest surviving take is where it belongs.
  //
  // A scene whose material was removed outright is a different thing, and used
  // to be treated the same. Clamping it kept it at near-zero length on the cut
  // boundary, still carrying its words and its voice clip — so tightening a
  // recording bunched narration at the cuts, describing footage that was gone.
  const at = (seconds: number) => (keeps ? clampThroughCuts(seconds, keeps) : seconds);
  const scenes = (script?.scenes ?? [])
    .map((scene) => ({
      id: scene.id,
      script: scene.script,
      pauseBefore: scene.pauseBefore ?? 0,
      rawStart: scene.sourceStart ?? 0,
      rawEnd: scene.sourceEnd ?? (scene.sourceStart ?? 0) + Math.max(0.5, scene.duration),
    }))
    .filter((scene) => !keeps || survivesCuts(scene.rawStart, scene.rawEnd, keeps))
    .map((scene) => ({
      id: scene.id,
      script: scene.script,
      pauseBefore: scene.pauseBefore,
      sourceStart: at(scene.rawStart),
      sourceEnd: at(scene.rawEnd),
    }));

  const voiceClips: VoiceClip[] = project.voice
    .filter((entry) => entry.sceneId && entry.asset && entry.durationSeconds > 0)
    .map((entry) => ({ sceneId: entry.sceneId!, assetKey: entry.asset!.key, duration: entry.durationSeconds }));

  // An action inside a removed stretch is dropped rather than clamped: the
  // thing it pointed at is no longer on screen, and a zoom onto a moment that
  // was cut is worse than no zoom.
  const actions: Action[] = project.actions
    .filter((action) => !keeps || mapThroughCuts(action.timestamp, keeps) !== null)
    .map((action) => ({
      id: action.id,
      timestamp: keeps ? (mapThroughCuts(action.timestamp, keeps) ?? action.timestamp) : action.timestamp,
      type: action.type,
      source: action.source,
      label: action.label ?? undefined,
      confidence: action.confidence ?? undefined,
      target:
        action.x !== null && action.y !== null && action.width !== null && action.height !== null
          ? { x: action.x, y: action.y, width: action.width, height: action.height }
          : undefined,
    }));

  // Captions clamp rather than drop: a cue straddling a cut should still be
  // readable, just shorter.
  const segments: TranscriptSegment[] = (project.transcript?.segments ?? [])
    .map((segment) => ({
      start: at(segment.start),
      end: at(segment.end),
      text: segment.text,
      confidence: segment.confidence ?? undefined,
    }))
    .filter((segment) => segment.end > segment.start + 0.05);

  // With a plan, the body runs for as long as the kept stretches total; without
  // one, for as long as the recording.
  const bodyDuration = keeps ? (plan?.keptSeconds ?? 0) || 1 : (source.durationSeconds ?? 1);

  /**
   * The backdrop a recording is mounted on, on its first build only.
   *
   * The workspace's own colours where somebody has set them: a team shipping
   * product demos wants every video to look like theirs, and that outranks each
   * one matching its own screenshot.
   *
   * Where nobody has — and the stock kit is nobody — the recording's own colours
   * are the better answer. Defaulting an unconfigured workspace to the brand
   * would paint every video the same stock navy, which is the "stock frame
   * dropped behind someone else's footage" that sampling exists to avoid.
   *
   * Either way, only when there is nothing to carry forward. A background is a
   * decision someone may already have made, and this must never overwrite it.
   * Sampling frames is also real work, so it is not even asked for otherwise.
   */
  const derivedBackdrop = previous?.sections.body.background
    ? undefined
    : isBrandConfigured(brand)
      ? brandBackgroundFor("mesh", brand)
      : await backdropFromRecording(source.key, source.durationSeconds ?? 1);

  const result = buildTimeline({
    projectId: project.id,
    projectName: project.name,
    // Derived from the recording every time, never carried over from the last
    // build. Nothing in the product lets a user choose the timeline's rate — the
    // render page's fps is a separate setting on the render job — so preserving
    // the previous value would only preserve a stale guess, and a project
    // ingested before this was measured would keep the wrong rate for ever.
    fps: source.fps ? snapFps(source.fps) : 30,
    // Left to the builder's default for the same reason as fps: nothing in the
    // product sets the composition's size — the render page's resolution is a
    // separate setting on the render job — so carrying the previous value
    // forward preserves a stale guess rather than a decision.
    width: undefined,
    height: undefined,
    body: {
      assetKey: source.key,
      duration: bodyDuration,
      trimStart: previous?.sections.body.trimStart,
      fit: previous?.sections.body.fit,
      // Derived from the recording every rebuild rather than carried forward:
      // it is a fact about the file, and replacing the recording must not leave
      // the card shaped like the one before it.
      aspect: source.width && source.height ? source.width / source.height : undefined,
      segments: keeps ?? [],
      background: previous?.sections.body.background ?? derivedBackdrop,
      audioAssetKey: sourceAudio?.key,
      proxyAssetKey: proxy?.key,
      originalAudio: previousOriginalAudio(previous),
      voiceId: previous?.sections.body.voiceId,
    },
    scenes,
    voiceClips,
    actions,
    captions: {
      enabled: previous?.captions.enabled ?? true,
      style: previous?.captions.style,
      segments,
    },
    // The brand only dresses a card this rebuild is creating. A card that
    // already exists has been looked at, and possibly changed, and a workspace
    // palette is a starting point rather than a standing instruction.
    head: withBrand(
      withWrittenWords(
        // The AI's title where there is one, so a first build never shows the
        // filename at all; the project name only where the script has not run.
        toBookendSpec(previous, "head") ?? defaultHead(cards?.headTitle?.trim() || project.name),
        { title: cards?.headTitle, subtitle: cards?.headSubtitle },
        // And a card still reading the filename from an earlier build counts as
        // unwritten, so the title lands the moment the script produces one.
        project.name,
      ),
      brand,
      !toBookendSpec(previous, "head"),
    ),
    end: withBrand(
      withWrittenWords(toBookendSpec(previous, "end") ?? defaultEnd(), { title: cards?.endTitle }),
      brand,
      !toBookendSpec(previous, "end"),
    ),
    transitions: previous?.transitions,
    focus: {
      defaultMode: "zoom",
      defaultCursor: true,
      defaultZoom: 1.35,
      defaultDuration: 1.5,
    },
  });

  // How the recording is framed is a decision someone made about how the video
  // should look, not something derived from the footage, so a rebuild carries
  // it over. `aspect` deliberately does not — that one *is* derived.
  //
  // With nothing to carry, the recording is framed rather than left edge to
  // edge, because the backdrop chosen above only means anything if some of it
  // is visible.
  result.timeline.sections.body.frame = previous?.sections.body.frame ?? RECORDING_FRAME;

  // The effects layer belongs to whoever edited it.
  //
  // A timeline that already exists carries its own effects: seeding from the
  // actions again would move anything that had been dragged, resurrect anything
  // deleted, and drop anything added by hand. The seed happens once, in
  // `buildTimeline`, for a project that has no timeline yet.
  //
  // One limitation worth knowing: an effect's times are in timeline seconds, so
  // a rebuild that changes the cut plan can leave one sitting over different
  // footage. It stays inside the recording and is draggable, which is the
  // recoverable version of that problem rather than the silent one.
  if (previous) {
    result.timeline.sections.body.focus = carryFocusEffects(
      previous.sections.body.focus,
      result.timeline.sections.body.duration,
    );
  }

  return result;
}

/**
 * The user's own choice about the recording's audio, so a rebuild does not undo
 * it.
 *
 * `enabled` is only carried forward when it contradicts what the default would
 * have produced last time — that contradiction is the evidence a person went
 * and changed it. Carrying it unconditionally would mean the first voice
 * generation never mutes the original, because the previous build had no
 * narration and so left it on; recomputing it unconditionally would silently
 * undo the user's decision on every script edit.
 */
function previousOriginalAudio(previous: Timeline | undefined): { enabled?: boolean; volume?: number } | undefined {
  const track = previous?.audio.find((entry) => entry.role === "original");
  if (!track) return undefined;

  const hadNarration = previous?.audio.some((entry) => entry.role.endsWith("-voice")) ?? false;

  // A narrated project stays narrated across a rebuild.
  //
  // This used to infer the setting from whether *this* build produced any
  // narration, which is wrong in the one moment it matters. Rewriting the
  // script deletes the old one, so its voice clips are unlinked and the very
  // next rebuild sees no narration at all — the default then switched the
  // recording's own sound back on, and the editor played the speaker's voice
  // until the new audio arrived a minute later. That looked exactly like the
  // rewrite having failed to generate a voice.
  //
  // Once a project has been narrated, the state of that track is a decision,
  // not something to re-derive from a half-finished pipeline.
  if (hadNarration) return { enabled: track.enabled, volume: track.volume };

  // Never narrated: the default is to keep the recording's sound, so only a
  // deliberate mute is worth carrying forward.
  return { enabled: track.enabled === false ? false : undefined, volume: track.volume };
}

export function readCutPlan(data: unknown): CutPlan | undefined {
  if (!data || typeof data !== "object") return undefined;
  const plan = data as CutPlan;
  return Array.isArray(plan.keeps) && plan.keeps.length > 0 ? plan : undefined;
}

function readPreviousTimeline(data: unknown): Timeline | undefined {
  if (!data) return undefined;
  const parsed = safeValidateTimeline(data);
  // A timeline that no longer validates (schema change, hand-edited row) is
  // discarded rather than allowed to poison the rebuild.
  return parsed.success ? parsed.data : undefined;
}

/** Dresses a newly created bookend in the workspace's colours and faces. */
function withBrand(spec: BookendSpec, brand: BrandKit, isNew: boolean): BookendSpec {
  if (!isNew || spec.content.kind !== "card") return spec;
  return {
    ...spec,
    content: applyBrandToCard(spec.content, brand),
    background: brandBackground(brand),
  };
}

/**
 * Fills a bookend's card with the words the script pass wrote, if nobody has
 * written on it.
 *
 * `placeholder` is what this build put there itself. The head card starts as
 * the project's name — a filename off an upload — so without it every generated
 * title was refused on the grounds that the card already had text.
 */
function withWrittenWords(
  spec: BookendSpec,
  words: { title?: string; subtitle?: string },
  placeholder?: string,
): BookendSpec {
  if (spec.content.kind !== "card") return spec;
  return { ...spec, content: fillCardWords(spec.content, words, { placeholder }) };
}

function toBookendSpec(previous: Timeline | undefined, which: "head" | "end"): BookendSpec | undefined {
  const scene = previous?.sections[which];
  if (!scene) return undefined;
  return {
    enabled: scene.enabled,
    duration: scene.duration,
    content: scene.content,
    background: scene.background,
    script: scene.script,
    voiceId: scene.voiceId,
  };
}

/** Voice clips for HEAD and END, looked up by their reserved scene ids. */
export async function attachBookendVoice(projectId: string, result: BuildTimelineResult): Promise<void> {
  // Keyed by `bookend`, not by a reserved `sceneId`. The old query looked for
  // sceneId "head", which no writer could ever produce — sceneId is a foreign
  // key to a uuid — so this loop always found nothing and bookend narration was
  // silently never attached.
  const bookends = await prisma.voiceAsset.findMany({
    where: { projectId, bookend: { in: ["head", "end"] } },
    include: { asset: true },
  });

  for (const entry of bookends) {
    if (!entry.asset || entry.durationSeconds <= 0) continue;
    const clip = { assetKey: entry.asset.key, duration: entry.durationSeconds };
    const role = entry.bookend === "head" ? "head-voice" : "end-voice";
    const section = entry.bookend === "head" ? result.timeline.sections.head : result.timeline.sections.end;
    if (!section?.enabled) continue;

    result.timeline.audio = result.timeline.audio.filter((track) => track.role !== role);

    const sections = result.timeline.sections;
    const bodyStart =
      (sections.head?.enabled ? sections.head.duration : 0) - (result.timeline.transitions.headToBody?.duration ?? 0);
    const sectionStart =
      entry.bookend === "head"
        ? 0
        : bodyStart + sections.body.duration - (result.timeline.transitions.bodyToEnd?.duration ?? 0);

    // The voice this one must not talk over. HEAD speaks first so it waits for
    // nothing; END waits for the last body line, whose real end is read off the
    // tracks rather than assumed to be the end of the recording.
    const after =
      entry.bookend === "head"
        ? 0
        : result.timeline.audio
            .filter((track) => track.role === "body-voice" && track.enabled)
            .reduce((latest, track) => Math.max(latest, track.startAt + track.duration), 0);

    // Shared with the builder on purpose: these two computed the placement
    // separately and had already drifted apart once.
    const placed = placeBookendVoice({
      sectionStart: Math.max(0, sectionStart),
      sectionDuration: section.duration,
      voiceDuration: clip.duration,
      after,
      offset: section.voiceOffset,
      label: entry.bookend === "head" ? "HEAD" : "END",
    });

    result.timeline.audio.push({
      id: `voice-${entry.bookend}`,
      role,
      enabled: section.voiceEnabled !== false,
      assetKey: clip.assetKey,
      startAt: placed.startAt,
      duration: placed.duration,
      trimStart: 0,
      volume: 1,
      fadeIn: 0.1,
      fadeOut: 0.1,
      loop: false,
    });
    if (section.voiceEnabled !== false) result.warnings.push(...placed.warnings);
  }
}
