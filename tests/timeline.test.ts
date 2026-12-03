import { describe, expect, it } from "vitest";
import { audibleTracks, computeLayout, timelineDuration, timelineSchema } from "@veyso/core";
import { buildTimeline, defaultEnd, defaultHead, planFocusEffects, setOriginalAudio } from "@veyso/timeline";

const body = { assetKey: "abc-recording.mp4", duration: 48, audioAssetKey: "abc-recording.mp3" };

describe("buildTimeline", () => {
  it("produces a valid timeline from a bare recording", () => {
    const { timeline } = buildTimeline({ body });
    expect(() => timelineSchema.parse(timeline)).not.toThrow();
    expect(timeline.sections.head).toBeUndefined();
    expect(timeline.sections.end).toBeUndefined();
    expect(timelineDuration(timeline)).toBeCloseTo(48);
  });

  it("subtracts transition overlap from the total duration", () => {
    const { timeline } = buildTimeline({
      body,
      head: defaultHead("Ship the update"),
      end: defaultEnd(),
      transitions: { headToBody: { type: "zoom", duration: 0.6 }, bodyToEnd: { type: "fade", duration: 0.8 } },
    });
    // 4 + 48 + 5 - 0.6 - 0.8
    expect(timelineDuration(timeline)).toBeCloseTo(55.6);
  });

  it("clamps a transition that is longer than the sections it joins", () => {
    const { timeline } = buildTimeline({
      body: { ...body, duration: 2 },
      head: { enabled: true, duration: 1, content: { kind: "card", title: "Hi", align: "center" } },
      transitions: { headToBody: { type: "fade", duration: 5 } },
    });
    expect(timeline.transitions.headToBody!.duration).toBeLessThanOrEqual(1);
    expect(() => timelineSchema.parse(timeline)).not.toThrow();
  });

  it("keeps HEAD and END independent of the BODY", () => {
    const withHead = buildTimeline({ body, head: defaultHead("Only a head") }).timeline;
    const withEnd = buildTimeline({ body, end: defaultEnd() }).timeline;
    expect(withHead.sections.head?.enabled).toBe(true);
    expect(withHead.sections.end).toBeUndefined();
    expect(withEnd.sections.end?.enabled).toBe(true);
    expect(withEnd.sections.head).toBeUndefined();
  });

  it("requires a BODY section", () => {
    expect(() => timelineSchema.parse({ sections: {} })).toThrow();
  });
});

describe("narration packing", () => {
  const scenes = [
    { id: "scene-1", script: "One", sourceStart: 0, sourceEnd: 5 },
    { id: "scene-2", script: "Two", sourceStart: 5, sourceEnd: 10 },
  ];

  it("never overlaps two narration clips", () => {
    const { timeline } = buildTimeline({
      body: { ...body, duration: 20 },
      scenes,
      voiceClips: [
        { sceneId: "scene-1", assetKey: "v1.mp3", duration: 8 },
        { sceneId: "scene-2", assetKey: "v2.mp3", duration: 4 },
      ],
    });
    const voice = timeline.audio.filter((track) => track.role === "body-voice");
    expect(voice).toHaveLength(2);
    expect(voice[1].startAt).toBeGreaterThanOrEqual(voice[0].startAt + voice[0].duration);
  });

  it("warns and drops narration that cannot fit the recording", () => {
    const { timeline, warnings } = buildTimeline({
      body: { ...body, duration: 3 },
      scenes: [scenes[0]],
      voiceClips: [{ sceneId: "scene-1", assetKey: "v1.mp3", duration: 30 }],
    });
    expect(timeline.audio.filter((track) => track.role === "body-voice")).toHaveLength(0);
    expect(warnings.join(" ")).toMatch(/longer than the whole recording/);
  });

  it("mutes the narration when the original audio is kept on", () => {
    const { timeline } = buildTimeline({
      body: { ...body, originalAudio: { enabled: true } },
      scenes,
      voiceClips: [{ sceneId: "scene-1", assetKey: "v1.mp3", duration: 2 }],
    });
    const voice = timeline.audio.filter((track) => track.role === "body-voice");

    // Muted, not dropped: switching the original back off brings it back.
    expect(voice).toHaveLength(1);
    expect(voice[0].enabled).toBe(false);
  });
});

describe("focus planning", () => {
  const target = { x: 0.4, y: 0.4, width: 0.2, height: 0.1 };

  it("skips actions with no on-screen target", () => {
    const effects = planFocusEffects([{ id: "a1", timestamp: 5, type: "unknown", source: "vision" }], 30);
    expect(effects).toHaveLength(0);
  });

  it("never produces overlapping effects", () => {
    const effects = planFocusEffects(
      [
        { id: "a1", timestamp: 5, type: "click", source: "metadata", target },
        { id: "a2", timestamp: 5.8, type: "click", source: "metadata", target },
        { id: "a3", timestamp: 12, type: "click", source: "metadata", target },
      ],
      30,
    );
    for (let i = 1; i < effects.length; i += 1) {
      expect(effects[i].start).toBeGreaterThanOrEqual(effects[i - 1].start + effects[i - 1].duration);
    }
  });

  it("keeps every effect inside the BODY section", () => {
    const effects = planFocusEffects([{ id: "a1", timestamp: 9.9, type: "click", source: "metadata", target }], 10);
    for (const effect of effects) {
      expect(effect.start + effect.duration).toBeLessThanOrEqual(10.001);
    }
  });
});

describe("computeLayout", () => {
  it("gives the editor and the renderer identical frame numbers", () => {
    const { timeline } = buildTimeline({
      body,
      head: defaultHead("Title"),
      end: defaultEnd(),
      transitions: { headToBody: { type: "zoom", duration: 0.6 }, bodyToEnd: { type: "fade", duration: 0.8 } },
    });
    const layout = computeLayout(timeline);
    expect(layout.head).toEqual({ from: 0, durationInFrames: 120 });
    expect(layout.body.from).toBe(102); // 120 - 18 frames of overlap
    expect(layout.totalFrames).toBe(Math.round(55.6 * 30));
    // Calling it twice must not drift.
    expect(computeLayout(timeline)).toEqual(layout);
  });
});

describe("original audio", () => {
  const narrated = {
    scenes: [{ id: "s1", script: "Hello", sourceStart: 0, sourceEnd: 4 }],
    voiceClips: [{ sceneId: "s1", assetKey: "voice/a.mp3", duration: 3 }],
  };

  it("plays at full volume when there is no narration to sit under", () => {
    const { timeline } = buildTimeline({ body });
    const track = timeline.audio.find((entry) => entry.role === "original");

    // Silent-by-default would be the worst possible outcome of a failed voice step.
    expect(track?.enabled).toBe(true);
    expect(track?.volume).toBe(1);
  });

  it("is muted but kept as a layer when narration replaces it", () => {
    const { timeline } = buildTimeline({ body, ...narrated });
    const track = timeline.audio.find((entry) => entry.role === "original");

    // Kept, not deleted: the editor shows it as a layer the user can bring back
    // without rebuilding the timeline.
    expect(track).toBeDefined();
    expect(track?.enabled).toBe(false);
  });

  it("plays from its own file so the BODY video can stay muted", () => {
    const { timeline } = buildTimeline({ body });
    expect(timeline.audio.find((entry) => entry.role === "original")?.assetKey).toBe("abc-recording.mp3");
  });

  it("plays at full volume, alone, when the user keeps it over narration", () => {
    const { timeline } = buildTimeline({
      body: { ...body, originalAudio: { enabled: true } },
      ...narrated,
    });
    const track = timeline.audio.find((entry) => entry.role === "original");

    // Nothing is talking over it any more, so there is nothing to duck under.
    expect(track?.enabled).toBe(true);
    expect(track?.volume).toBe(1);
    expect(timeline.audio.some((entry) => entry.role === "body-voice" && entry.enabled)).toBe(false);
  });

  it("switching it on mutes the narration, and off brings the narration back", () => {
    const { timeline } = buildTimeline({ body, ...narrated });

    setOriginalAudio(timeline, true);
    expect(timeline.audio.find((entry) => entry.role === "original")?.enabled).toBe(true);
    expect(timeline.audio.filter((entry) => entry.role === "body-voice").every((entry) => !entry.enabled)).toBe(true);

    setOriginalAudio(timeline, false);
    expect(timeline.audio.find((entry) => entry.role === "original")?.enabled).toBe(false);
    expect(timeline.audio.filter((entry) => entry.role === "body-voice").every((entry) => entry.enabled)).toBe(true);
  });

  it("never plays BODY narration over an original saved as on", () => {
    // A timeline saved before the two were exclusive can have both switched on.
    const { timeline } = buildTimeline({ body, ...narrated });
    for (const track of timeline.audio) track.enabled = true;

    const roles = audibleTracks(timeline.audio).map((track) => track.role);
    expect(roles).toContain("original");
    expect(roles).not.toContain("body-voice");
  });

  it("creates no layer, and warns, when the recording is silent", () => {
    const { timeline, warnings } = buildTimeline({ body: { assetKey: "silent.mp4", duration: 10 } });

    expect(timeline.audio.find((entry) => entry.role === "original")).toBeUndefined();
    expect(warnings.join(" ")).toMatch(/no audio track/);
  });
});
