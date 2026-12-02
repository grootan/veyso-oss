import {
  demoFingerprint,
  demoSourceLines,
  demoTexts,
  timelineSchema,
  type SourceLine,
  type Timeline,
} from "@veyso/core";
import type { Prisma } from "@prisma/client";
import { prisma } from "./client.js";

/**
 * What a product demo's languages are read from, loaded the same way by the
 * API (to quote, and to tell when a language is out of date) and by the worker
 * (to translate). Two loaders would drift, and a language fingerprinted from a
 * different timeline than the API's would read as out of date the moment it
 * was made.
 */

/**
 * The stored timeline, with anything derivable filled in.
 *
 * `aspect` — the recording's own width ÷ height — was added after most of these
 * rows were written, and the framed layout is visibly wrong without it: the
 * card falls back to the whole padded area, so its corners and its shadow sit
 * away from the edge of the picture and read as a second card behind the first.
 *
 * It is a fact about the file rather than a choice someone made, so it is
 * recomputed here instead of waiting for the next rebuild to notice. Filled in
 * on the way out and not written back — the editor persists it with the next
 * edit, and a read has no business quietly mutating a row.
 *
 * Shared by the editor's routes and the languages, which must fingerprint
 * exactly the timeline the editor is given, since the browser fingerprints
 * that one when it renders the master.
 */
export async function loadTimeline(projectId: string) {
  const row = await prisma.timeline.findUnique({ where: { projectId } });
  if (!row) return null;

  const data = row.data as { sections?: { body?: { assetKey?: string; aspect?: number } } } | null;
  const body = data?.sections?.body;
  if (!body || typeof body.aspect === "number" || !body.assetKey) return row;

  const asset = await prisma.videoAsset.findFirst({
    where: { projectId, key: body.assetKey },
    select: { width: true, height: true },
  });
  if (!asset?.width || !asset.height) return row;

  body.aspect = asset.width / asset.height;
  return { ...row, data: data as unknown as Prisma.JsonValue };
}

/** A product demo's narration as it now stands: the timeline, its lines and their fingerprint. */
export interface DemoSource {
  timeline: Timeline;
  lines: SourceLine[];
  fingerprint: string;
}

/** The product demo's source, or null when it has no timeline that reads. */
export async function loadDemoSource(projectId: string): Promise<DemoSource | null> {
  const row = await loadTimeline(projectId);
  const parsed = row ? timelineSchema.safeParse(row.data) : null;
  if (!parsed?.success) return null;
  const timeline = parsed.data;
  const [scenes, bookends] = await Promise.all([
    prisma.scene.findMany({
      where: { projectId, scriptRef: { isCurrent: true } },
      select: { id: true, script: true },
    }),
    prisma.voiceAsset.findMany({
      where: { projectId, bookend: { in: ["head", "end"] } },
      select: { bookend: true, text: true, createdAt: true, asset: { select: { key: true } } },
    }),
  ]);
  const lines = demoSourceLines(
    timeline,
    demoTexts({
      timeline,
      scenes,
      bookends: bookends.map((one) => ({ ...one, assetKey: one.asset?.key ?? null })),
    }),
  );
  return { timeline, lines, fingerprint: demoFingerprint(timeline) };
}

/**
 * The narrator each voice track was spoken by, keyed by track id: the voice of
 * the clip the timeline plays. A language is spoken by the same narrator as
 * the English it replaces, card by card. A track whose clip has no voice row
 * is left out, and the caller falls back to the project's narrator.
 */
export async function demoVoiceIds(projectId: string, timeline: Timeline): Promise<Record<string, string>> {
  const tracks = timeline.audio.filter((track) => track.role.endsWith("-voice") && track.assetKey);
  const keys = tracks.map((track) => track.assetKey!);
  if (keys.length === 0) return {};
  const voices = await prisma.voiceAsset.findMany({
    where: { projectId, asset: { key: { in: keys } } },
    select: { voiceId: true, asset: { select: { key: true } } },
  });
  const byKey = new Map(voices.flatMap((one) => (one.asset && one.voiceId ? [[one.asset.key, one.voiceId]] : [])));
  const ids: Record<string, string> = {};
  for (const track of tracks) {
    const voiceId = byKey.get(track.assetKey!);
    if (voiceId) ids[track.id] = voiceId;
  }
  return ids;
}
