import { describe, expect, it } from "vitest";
import { applyBookendVoiceOffset, buildTimeline, type BuildTimelineInput } from "@veyso/timeline";

/**
 * Two voices must never talk at once.
 *
 * HEAD and END sit on the finished video's clock at positions that deliberately
 * overlap their neighbours — a transition is a cross-fade, so BODY starts
 * before HEAD has finished playing and END starts before BODY has finished.
 * That is right for the picture and wrong for the voice: pinning narration to
 * those same positions made the outro talk over the last line of the body.
 *
 * These pin the audio to the rule that matters — no two narration tracks may
 * ever occupy the same second — while leaving the visual overlap alone.
 *
 * Placement only. Whether bookend voice is stored and found again is
 * `bookend-voice.test.ts`.
 */
const CARD = { kind: "card", title: "Hello" } as const;

const build = (over: Partial<BuildTimelineInput> = {}) =>
  buildTimeline({
    projectName: "Bookends",
    body: { assetKey: "body.mp4", duration: 60 },
    scenes: [
      { id: "a", script: "First.", sourceStart: 0, sourceEnd: 2 },
      // Anchored hard against the end of the recording, which is where the END
      // narration wants to be too.
      { id: "z", script: "Last.", sourceStart: 57, sourceEnd: 59 },
    ],
    voiceClips: [
      { sceneId: "a", assetKey: "a.mp3", duration: 2 },
      { sceneId: "z", assetKey: "z.mp3", duration: 3 },
    ],
    head: { duration: 4, content: CARD, script: "Intro.", voice: { assetKey: "head.mp3", duration: 3.5 } },
    end: { duration: 4, content: CARD, script: "Outro.", voice: { assetKey: "end.mp3", duration: 3 } },
    ...over,
  });

/** Every narration track that is actually heard, in the order it is heard. */
const voices = (result: ReturnType<typeof build>) =>
  result.timeline.audio
    .filter((track) => track.role.endsWith("-voice") && track.enabled)
    .sort((a, b) => a.startAt - b.startAt)
    .map((track) => ({
      role: track.role,
      from: track.startAt,
      to: Number((track.startAt + track.duration).toFixed(3)),
    }));

/** The pairs that are speaking at the same time. */
const collisions = (result: ReturnType<typeof build>) => {
  const spoken = voices(result);
  const clashes: string[] = [];
  for (let i = 1; i < spoken.length; i += 1) {
    const previous = spoken[i - 1];
    const current = spoken[i];
    if (current.from < previous.to - 0.001) {
      clashes.push(`${previous.role} runs to ${previous.to}s but ${current.role} starts at ${current.from}s`);
    }
  }
  return clashes;
};

describe("where bookend narration speaks", () => {
  it("never speaks over the body narration", () => {
    expect(collisions(build())).toEqual([]);
  });

  it("holds the first body line until the HEAD card has stopped talking", () => {
    const first = voices(build()).find((track) => track.role === "body-voice");
    const head = voices(build()).find((track) => track.role === "head-voice");
    expect(first!.from).toBeGreaterThanOrEqual(head!.to - 0.001);
  });

  it("does not hold anything back for a HEAD voice nobody hears", () => {
    const silent = build({
      head: {
        duration: 4,
        content: CARD,
        script: "Intro.",
        voiceEnabled: false,
        voice: { assetKey: "head.mp3", duration: 3.5 },
      },
    });
    // With the HEAD muted the first line goes back to where the recording wants
    // it — BODY's own start — rather than waiting for silence to finish.
    const first = voices(silent).find((track) => track.role === "body-voice");
    expect(first!.from).toBeCloseTo(3.4, 3);
  });

  it("still collides with nothing when there is no body narration at all", () => {
    expect(collisions(build({ scenes: [], voiceClips: [] }))).toEqual([]);
  });

  it("keeps the END card's voice inside the END card", () => {
    const result = build();
    const end = result.timeline.audio.find((track) => track.role === "end-voice");
    const sections = result.timeline.sections;
    const endStart =
      (sections.head?.enabled ? sections.head.duration : 0) -
      (result.timeline.transitions.headToBody?.duration ?? 0) +
      sections.body.duration -
      (result.timeline.transitions.bodyToEnd?.duration ?? 0);
    expect(end).toBeDefined();
    expect(end!.startAt).toBeGreaterThanOrEqual(endStart);
    expect(end!.startAt + end!.duration).toBeLessThanOrEqual(endStart + sections.end!.duration + 0.001);
  });

  it("can be silenced without discarding the audio it was given", () => {
    const result = build({
      head: {
        duration: 4,
        content: CARD,
        script: "Intro.",
        voiceEnabled: false,
        voice: { assetKey: "head.mp3", duration: 3.5 },
      },
    });
    const head = result.timeline.audio.find((track) => track.role === "head-voice");
    // Kept, so turning it back on is a toggle rather than a re-synthesis.
    expect(head).toBeDefined();
    expect(head!.enabled).toBe(false);
    expect(head!.assetKey).toBe("head.mp3");
  });

  it("can be nudged later by hand", () => {
    const at = (r: ReturnType<typeof build>) => r.timeline.audio.find((track) => track.role === "end-voice")!.startAt;
    const moved = build({
      end: {
        duration: 6,
        content: CARD,
        script: "Outro.",
        voiceOffset: 1,
        voice: { assetKey: "end.mp3", duration: 3 },
      },
    });
    const plain = build({
      end: { duration: 6, content: CARD, script: "Outro.", voice: { assetKey: "end.mp3", duration: 3 } },
    });
    expect(at(moved)).toBeCloseTo(at(plain) + 1, 3);
  });

  it("says so when a nudge would push the voice off the end of the card", () => {
    const result = build({
      end: {
        duration: 4,
        content: CARD,
        script: "Outro.",
        voiceOffset: 5,
        voice: { assetKey: "end.mp3", duration: 3 },
      },
    });
    expect(result.warnings.join(" ")).toMatch(/END/i);
  });
});

/**
 * The editor writes the timeline JSON straight back; nothing re-runs the
 * builder on save. So the control that moves a clip has to move the clip, not
 * just record the wish — otherwise it does nothing at all on every project that
 * already exists, which is most of them.
 */
describe("moving a bookend voice from the editor", () => {
  it("moves the track, not just the stored offset", () => {
    const timeline = build().timeline;
    const before = timeline.audio.find((track) => track.role === "end-voice")!.startAt;
    applyBookendVoiceOffset(timeline, "end", 1);
    const after = timeline.audio.find((track) => track.role === "end-voice")!;
    expect(timeline.sections.end!.voiceOffset).toBeCloseTo(1, 3);
    expect(after.startAt).toBeGreaterThan(before);
  });

  it("lands exactly where a rebuild would put it", () => {
    // Drag in the editor…
    const dragged = build().timeline;
    applyBookendVoiceOffset(dragged, "end", 1.5);

    // …then rebuild the project from scratch with the offset it recorded.
    const rebuilt = build({
      end: {
        duration: 4,
        content: CARD,
        script: "Outro.",
        voiceOffset: 1.5,
        voice: { assetKey: "end.mp3", duration: 3 },
      },
    }).timeline;

    const at = (t: typeof dragged) => t.audio.find((track) => track.role === "end-voice")!.startAt;
    expect(at(dragged)).toBeCloseTo(at(rebuilt), 3);
  });

  it("refuses to drag the clip outside its own card", () => {
    const timeline = build().timeline;
    applyBookendVoiceOffset(timeline, "end", 30);
    const end = timeline.audio.find((track) => track.role === "end-voice")!;
    const sections = timeline.sections;
    const endStart =
      (sections.head?.enabled ? sections.head.duration : 0) -
      (timeline.transitions.headToBody?.duration ?? 0) +
      sections.body.duration -
      (timeline.transitions.bodyToEnd?.duration ?? 0);
    expect(end.startAt + end.duration).toBeLessThanOrEqual(endStart + sections.end!.duration + 0.001);
  });
});
