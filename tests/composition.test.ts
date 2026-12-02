import { describe, expect, it } from "vitest";
import { computeLayout, type Action } from "@veyso/core";
import { buildTimeline, defaultEnd, defaultHead } from "@veyso/timeline";
import { activeFocus, audioTrackFrames, calculateVeysoMetadata, cardBox, videoClips } from "@veyso/remotion";

const body = { assetKey: "source/a.mp4", duration: 20, audioAssetKey: "source/a.mp3" };
const target = { x: 0.3, y: 0.4, width: 0.2, height: 0.1 };

/**
 * These exercise the maths the composition renders from. Frames are the
 * contract between the editor preview and the encoder, so they are asserted
 * exactly rather than approximately.
 */

describe("composition metadata", () => {
  const combinations = [
    { name: "BODY only", head: undefined, end: undefined, expected: 20 },
    { name: "HEAD + BODY", head: defaultHead("Title"), end: undefined, expected: 24 },
    { name: "BODY + END", head: undefined, end: defaultEnd(), expected: 25 },
    { name: "HEAD + BODY + END", head: defaultHead("Title"), end: defaultEnd(), expected: 29 },
  ];

  for (const combination of combinations) {
    it(`renders ${combination.name}`, () => {
      const { timeline } = buildTimeline({
        body,
        head: combination.head,
        end: combination.end,
        transitions: { headToBody: { duration: 0 }, bodyToEnd: { duration: 0 } },
      });

      const metadata = calculateVeysoMetadata({ props: { timeline } });
      expect(metadata.fps).toBe(30);
      expect(metadata.width).toBe(1920);
      expect(metadata.height).toBe(1080);
      expect(metadata.durationInFrames).toBe(combination.expected * 30);
      expect(Boolean(metadata.props.timeline.sections.head)).toBe(Boolean(combination.head));
      expect(Boolean(metadata.props.timeline.sections.end)).toBe(Boolean(combination.end));
    });
  }

  it("rejects a timeline that does not validate", () => {
    expect(() => calculateVeysoMetadata({ props: { timeline: { sections: {} } as never } })).toThrow();
  });

  it("shortens the video by the transition overlap", () => {
    const { timeline } = buildTimeline({
      body,
      head: defaultHead("Title"),
      end: defaultEnd(),
      transitions: { headToBody: { type: "zoom", duration: 1 }, bodyToEnd: { type: "fade", duration: 1 } },
    });
    // 4 + 20 + 5 - 1 - 1
    expect(calculateVeysoMetadata({ props: { timeline } }).durationInFrames).toBe(27 * 30);
  });
});

describe("section layout", () => {
  it("starts BODY before HEAD ends, by exactly the transition length", () => {
    const { timeline } = buildTimeline({
      body,
      head: defaultHead("Title"),
      transitions: { headToBody: { type: "wipe", duration: 0.5 } },
    });
    const layout = computeLayout(timeline);
    expect(layout.head!.durationInFrames).toBe(120);
    expect(layout.body.from).toBe(120 - 15);
    expect(layout.headToBody).toEqual({ from: 105, durationInFrames: 15 });
  });

  it("omits a disabled section entirely", () => {
    const { timeline } = buildTimeline({
      body,
      head: { enabled: false, duration: 4, content: { kind: "card", title: "x", align: "center" } },
    });
    expect(computeLayout(timeline).head).toBeUndefined();
    expect(computeLayout(timeline).body.from).toBe(0);
  });
});

describe("focus effects at render time", () => {
  const actions: Action[] = [{ id: "a1", timestamp: 5, type: "click", source: "metadata", target }];
  const { timeline } = buildTimeline({ body, actions });
  const effect = timeline.sections.body.focus[0];

  it("plans one effect per targeted action", () => {
    expect(timeline.sections.body.focus).toHaveLength(1);
    // `zoom-cursor` was a zoom that also moved the pointer, which is a setting
    // rather than a mode of its own.
    expect(effect.mode).toBe("zoom");
    expect(effect.cursor).toBe(true);
    expect(effect.click).toBe(true);
  });

  it("is inactive before it starts and after it ends", () => {
    const startFrame = Math.round(effect.start * 30);
    const endFrame = startFrame + Math.round(effect.duration * 30);
    expect(activeFocus(timeline.sections.body.focus, 30, startFrame - 1)).toBeNull();
    expect(activeFocus(timeline.sections.body.focus, 30, endFrame)).toBeNull();
  });

  it("ramps in and back out rather than snapping", () => {
    const startFrame = Math.round(effect.start * 30);
    const total = Math.round(effect.duration * 30);

    const atStart = activeFocus(timeline.sections.body.focus, 30, startFrame);
    const atMiddle = activeFocus(timeline.sections.body.focus, 30, startFrame + Math.floor(total / 2));
    const atEnd = activeFocus(timeline.sections.body.focus, 30, startFrame + total - 1);

    expect(atStart!.amount).toBeCloseTo(0, 2);
    expect(atMiddle!.amount).toBeGreaterThan(0.9);
    expect(atEnd!.amount).toBeLessThan(0.3);
  });
});

describe("captions and audio", () => {
  it("places caption cues on the finished video's clock", () => {
    const { timeline } = buildTimeline({
      body,
      head: defaultHead("Title"),
      transitions: { headToBody: { type: "fade", duration: 0.6 } },
      captions: { enabled: true, segments: [{ start: 0, end: 3, text: "Hello" }] },
    });
    // BODY starts at 4 - 0.6 = 3.4s, so a cue at t=0 of the recording lands there.
    expect(timeline.captions.cues[0].start).toBeCloseTo(3.4, 2);
  });

  it("gives the recording's own audio a file, so the video element can stay muted", () => {
    const { timeline } = buildTimeline({ body: { ...body, originalAudio: { enabled: true } } });
    const original = timeline.audio.find((track) => track.role === "original");

    // Extracted to its own asset during ingest. The BODY video is always muted,
    // so exactly one thing plays this sound and it can be swapped for narration.
    expect(original?.assetKey).toBe("source/a.mp3");
  });
});

describe("rendering at a rate other than the timeline's", () => {
  // The render page offers 30fps for a 60fps project. The timeline stores
  // seconds, so the same document must lay out correctly at either rate.
  const sixty = buildTimeline({
    fps: 60,
    body: { ...body, duration: 20 },
    head: defaultHead("Title"),
    end: defaultEnd(),
    transitions: { headToBody: { type: "fade", duration: 0.6 }, bodyToEnd: { type: "fade", duration: 0.8 } },
  }).timeline;

  it("keeps every section at the same second", () => {
    const native = computeLayout(sixty);
    const halved = computeLayout(sixty, 30);

    expect(halved.end).toBeDefined();
    expect(halved.body.from / 30).toBeCloseTo(native.body.from / 60, 2);
    expect(halved.end!.from / 30).toBeCloseTo(native.end!.from / 60, 2);
    expect(halved.totalFrames / 30).toBeCloseTo(native.totalFrames / 60, 2);
  });

  it("never schedules the END card past the last frame", () => {
    // The bug this guards: laying out at 60 while Remotion counts at 30 put the
    // END card at frame 8805 of a 4553-frame render, so it silently vanished.
    for (const rate of [24, 25, 30, 50, 60]) {
      const layout = computeLayout(sixty, rate);
      expect(layout.end!.from + layout.end!.durationInFrames).toBeLessThanOrEqual(layout.totalFrames);
    }
  });
});

describe("captions follow the voice", () => {
  const scenes = [
    { id: "s1", script: "DeliverHub now includes a preview feature.", sourceStart: 0, sourceEnd: 5 },
    { id: "s2", script: "Just ask in plain language and it builds the report for you.", sourceStart: 6, sourceEnd: 12 },
  ];
  const spoken = [
    { sceneId: "s1", assetKey: "voice/a.mp3", duration: 3 },
    { sceneId: "s2", assetKey: "voice/b.mp3", duration: 4 },
  ];
  // What the presenter actually ad-libbed, which is not what the voice says.
  const transcript = [
    { start: 0, end: 5, text: "So in DeliverHub we have released this preview thing" },
    { start: 6, end: 12, text: "you can just like ask it and it does the report" },
  ];

  it("captions the narration, not the transcript", () => {
    const { timeline } = buildTimeline({
      body: { ...body, duration: 20 },
      scenes,
      voiceClips: spoken,
      captions: { enabled: true, segments: transcript },
    });

    const text = timeline.captions.cues.map((cue) => cue.text).join(" ");
    // The viewer hears the rewrite; reading the ad-lib underneath it is the bug.
    expect(text).toContain("DeliverHub now includes a preview feature");
    expect(text).not.toContain("this preview thing");
  });

  it("lands each cue inside the clip that speaks it", () => {
    const { timeline } = buildTimeline({
      body: { ...body, duration: 20 },
      scenes,
      voiceClips: spoken,
      captions: { enabled: true, segments: transcript },
    });

    for (const cue of timeline.captions.cues) {
      const clip = timeline.audio.find(
        (track) =>
          track.role === "body-voice" &&
          cue.start >= track.startAt - 0.01 &&
          cue.end <= track.startAt + track.duration + 0.01,
      );
      expect(clip, `cue "${cue.text}" sits outside every narration clip`).toBeDefined();
    }
  });

  it("still uses the transcript when nothing has been voiced", () => {
    const { timeline } = buildTimeline({
      body: { ...body, duration: 20 },
      scenes,
      captions: { enabled: true, segments: transcript },
    });

    expect(timeline.captions.cues.map((cue) => cue.text).join(" ")).toContain("this preview thing");
  });
});

describe("audio placement", () => {
  /**
   * The preview plays a 30fps proxy of what may be a 60fps timeline, so the
   * composition is counted at a different rate than the timeline declares.
   * Audio start times are seconds and must be converted at the *counting* rate.
   * Using the timeline's own rate put every clip at twice its frame index, and
   * narration slid further behind the picture the longer it played — while the
   * render, where the rates happen to agree, looked perfectly correct.
   */
  const track = { startAt: 3.4, duration: 4.73 };

  it("puts a clip at the same moment in time whatever the counting rate", () => {
    for (const fps of [24, 25, 30, 50, 60]) {
      const { from, durationInFrames } = audioTrackFrames(track, fps);
      expect(from / fps).toBeCloseTo(track.startAt, 1);
      expect(durationInFrames / fps).toBeCloseTo(track.duration, 1);
    }
  });

  it("would place a clip at twice its moment if handed the wrong rate", () => {
    // The bug, written down: a 60fps timeline counted at 30.
    const wrong = audioTrackFrames(track, 60);
    expect(wrong.from / 30).toBeCloseTo(6.8, 1);
    expect(wrong.from / 30).not.toBeCloseTo(track.startAt, 1);
  });

  it("never collapses a short clip to nothing", () => {
    expect(audioTrackFrames({ startAt: 0, duration: 0.001 }, 30).durationInFrames).toBe(1);
  });
});

describe("the framed card's box", () => {
  /**
   * The card has to be the picture, not the space around it. When it was the
   * padded area instead, a `contain`-fitted recording of a different shape sat
   * inside it with bars down each side — so the corners and the shadow traced
   * an edge nobody could see, and it read as a second card behind the first.
   */
  const inset = Math.round(1920 * 0.06); // 115

  it("matches the recording's shape, not the space available", () => {
    const box = cardBox(1920, 1080, inset, 4096 / 2234);
    expect(box.width / box.height).toBeCloseTo(4096 / 2234, 4);
    expect(box.width / box.height).not.toBeCloseTo((1920 - inset * 2) / (1080 - inset * 2), 2);
  });

  it("never exceeds the padded area in either direction", () => {
    for (const aspect of [0.5, 1, 1.78, 1.83, 2.4, 4]) {
      const box = cardBox(1920, 1080, inset, aspect);
      expect(box.width).toBeLessThanOrEqual(1920 - inset * 2 + 0.001);
      expect(box.height).toBeLessThanOrEqual(1080 - inset * 2 + 0.001);
      expect(box.width / box.height).toBeCloseTo(aspect, 4);
    }
  });

  it("fills the padded area when the recording's shape is unknown", () => {
    // Timelines written before `aspect` existed. Nothing better to do.
    expect(cardBox(1920, 1080, inset, undefined)).toEqual({ width: 1690, height: 850 });
  });

  it("is the whole frame when there is no inset", () => {
    expect(cardBox(1920, 1080, 0, 16 / 9)).toEqual({ width: 1920, height: 1080 });
  });
});

describe("cuts as clips", () => {
  /**
   * A cut is a list of ranges over the original, not a re-encoded file. These
   * assert the arithmetic that turns those ranges into clips, because an error
   * here is a frame of the wrong footage at an edit point — which reads as a
   * glitch, not as an edit.
   */
  it("plays the whole recording when nothing is cut", () => {
    expect(videoClips([], 0, 20, 30)).toEqual([{ from: 0, durationInFrames: 600, trimBefore: 0 }]);
    expect(videoClips(undefined, 0, 20, 30)).toEqual([{ from: 0, durationInFrames: 600, trimBefore: 0 }]);
  });

  it("honours trimStart when there are no segments", () => {
    expect(videoClips([], 2, 18, 30)).toEqual([{ from: 0, durationInFrames: 540, trimBefore: 60 }]);
  });

  it("lays kept stretches end to end with no gap between them", () => {
    const clips = videoClips(
      [
        { start: 0, end: 10 },
        { start: 25, end: 30 },
        { start: 40, end: 46 },
      ],
      0,
      21,
      30,
    );
    expect(clips).toEqual([
      { from: 0, durationInFrames: 300, trimBefore: 0 },
      { from: 300, durationInFrames: 150, trimBefore: 750 },
      { from: 450, durationInFrames: 180, trimBefore: 1200 },
    ]);
    // Every clip starts exactly where the last one ended: no gap, no overlap.
    for (let i = 1; i < clips.length; i += 1) {
      expect(clips[i].from).toBe(clips[i - 1].from + clips[i - 1].durationInFrames);
    }
  });

  it("totals the kept seconds, not the recording's length", () => {
    const clips = videoClips(
      [
        { start: 0, end: 84.58 },
        { start: 108.84, end: 118.56 },
        { start: 129.78, end: 144.01 },
      ],
      0,
      108.53,
      30,
    );
    const total = clips.reduce((sum, clip) => sum + clip.durationInFrames, 0);
    expect(total / 30).toBeCloseTo(108.53, 1);
  });

  it("ignores an empty or backwards range rather than emitting a zero-length clip", () => {
    const clips = videoClips(
      [
        { start: 0, end: 5 },
        { start: 9, end: 9 },
        { start: 20, end: 12 },
        { start: 30, end: 33 },
      ],
      0,
      8,
      30,
    );
    expect(clips).toHaveLength(2);
    expect(clips.every((clip) => clip.durationInFrames > 0)).toBe(true);
  });
});
