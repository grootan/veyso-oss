import { describe, expect, it } from "vitest";
import { clampNarrationWindow, narrationWindowCandidates, sourceSecondsAt, type WindowScene } from "@veyso/timeline";

/**
 * Which slice of a scene the narration is actually describing.
 *
 * `fitCutsToNarration` answers this by arithmetic: keep the front of the scene,
 * as much of it as the line takes to say. That reconciled the length of the
 * video with the length of the script, but it picks the wrong moment — scene 4
 * of the live project spans 165–300s and the arithmetic keeps 165.0–177.6,
 * which on a screen recording is usually a page still loading.
 *
 * So the choice is offered rather than computed: a handful of windows anchored
 * on things that actually happened, and a model picks one. These pin the
 * offering — that it is safe, that it always contains the answer we have today,
 * and that nothing it proposes can leave the scene it belongs to.
 */
const SCENE: WindowScene = {
  id: "scene-4",
  sourceStart: 165,
  sourceEnd: 300,
  narrationSeconds: 11.7,
};

describe("window candidates", () => {
  it("always offers the arithmetic answer, so the model can decline to move", () => {
    const candidates = narrationWindowCandidates(SCENE, {});
    const first = candidates[0];
    expect(first.start).toBeCloseTo(165, 3);
    // Marked, because a reply that picks it is a different fact from a reply
    // that could not be used — one is a judgement, the other is a fallback.
    expect(first.isDefault).toBe(true);
  });

  it("anchors a window on each click inside the scene", () => {
    const candidates = narrationWindowCandidates(SCENE, { actions: [172.4, 228.4, 281.0] });
    for (const at of [172.4, 228.4]) {
      expect(candidates.some((candidate) => Math.abs(candidate.start - at) < 0.01)).toBe(true);
    }
  });

  it("anchors a window where the picture changed", () => {
    const candidates = narrationWindowCandidates(SCENE, {
      visualScenes: [
        { start: 165, end: 210, description: "a list loads", actions: [], visualQuality: "good", relevance: 0.3 },
        {
          start: 210,
          end: 300,
          description: "the zoom is applied",
          actions: [],
          visualQuality: "good",
          relevance: 0.9,
        },
      ],
    });
    expect(candidates.some((candidate) => Math.abs(candidate.start - 210) < 0.01)).toBe(true);
  });

  it("never proposes anything outside the scene it belongs to", () => {
    const candidates = narrationWindowCandidates(SCENE, { actions: [100, 297, 350] });
    for (const candidate of candidates) {
      expect(candidate.start).toBeGreaterThanOrEqual(SCENE.sourceStart - 0.001);
      expect(candidate.end).toBeLessThanOrEqual(SCENE.sourceEnd + 0.001);
      expect(candidate.end).toBeGreaterThan(candidate.start);
    }
  });

  it("pulls a window back rather than letting it overrun the scene", () => {
    // An anchor near the end cannot hold a 12.6s window ahead of it, so the
    // window ends at the scene and starts far enough back to still fit.
    const candidates = narrationWindowCandidates(SCENE, { actions: [297] });
    const late = candidates.find((candidate) => candidate.end > 299)!;
    expect(late.end).toBeCloseTo(300, 1);
    expect(late.end - late.start).toBeGreaterThanOrEqual(SCENE.narrationSeconds);
  });

  it("collapses anchors that land on nearly the same frame", () => {
    const candidates = narrationWindowCandidates(SCENE, { actions: [200.0, 200.3, 200.6] });
    const near200 = candidates.filter((candidate) => Math.abs(candidate.start - 200) < 1.5);
    expect(near200).toHaveLength(1);
  });

  it("offers a short list, because a long one is not a choice", () => {
    const many = Array.from({ length: 40 }, (_, i) => 166 + i * 3);
    expect(narrationWindowCandidates(SCENE, { actions: many }).length).toBeLessThanOrEqual(6);
  });

  it("gives every candidate a stable id, so a reply can name one", () => {
    const candidates = narrationWindowCandidates(SCENE, { actions: [172.4, 228.4] });
    const ids = candidates.map((candidate) => candidate.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith("scene-4:"))).toBe(true);
  });

  it("keeps the whole scene when the scene is shorter than its line", () => {
    const tight: WindowScene = { id: "s", sourceStart: 0, sourceEnd: 4, narrationSeconds: 30 };
    const candidates = narrationWindowCandidates(tight, { actions: [1, 2, 3] });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ start: 0, end: 4, isDefault: true });
  });
});

/**
 * A window the model sized itself.
 *
 * Choosing between fixed-length candidates left the length to arithmetic —
 * every window was its line plus exactly 0.9s, so a busy stretch got no longer
 * than a quiet one and a cut could still land mid-action. Letting the model say
 * where a window ends is what removes that, and validation is what keeps it
 * safe: this codebase has a scar from free-form timestamps, so a range that
 * cannot be used must degrade to the arithmetic answer rather than reach a
 * timeline.
 */
describe("a window the model sized", () => {
  const clamp = (start: number, end: number) => clampNarrationWindow(SCENE, start, end);

  it("takes a range the model chose, when it is usable", () => {
    expect(clamp(228.4, 245.0)).toEqual({ start: 228.4, end: 245, adjusted: false });
  });

  it("lets a busy scene hold longer than its line", () => {
    // 11.7s of speech over 20s of footage: allowed, where the fixed formula
    // would have cut at 12.6s regardless of what was happening.
    expect(clamp(200, 220).adjusted).toBe(false);
  });

  it("stretches a window too short to carry its line", () => {
    // Four seconds cannot hold 11.7s of speech; the voice would outlive the
    // picture and run over whatever came next.
    const window = clamp(200, 204);
    // Compared with a tolerance because the subtraction, not the window, is
    // what loses the last digit: 211.7 - 200 is 11.699999999999989 in binary
    // floating point, and the window really is 11.7s long.
    expect(window.end - window.start).toBeGreaterThanOrEqual(SCENE.narrationSeconds - 1e-6);
    expect(window.adjusted).toBe(true);
  });

  it("refuses to keep most of the scene under one line", () => {
    // The whole point is fitting footage to narration. A window that runs the
    // length of the scene is the model declining to cut.
    const window = clamp(170, 300);
    expect(window.end - window.start).toBeLessThan(130);
    expect(window.adjusted).toBe(true);
  });

  it("pulls a window back inside the scene it belongs to", () => {
    const window = clamp(290, 340);
    expect(window.start).toBeGreaterThanOrEqual(SCENE.sourceStart);
    expect(window.end).toBeLessThanOrEqual(SCENE.sourceEnd);
    expect(window.adjusted).toBe(true);
  });

  it("rejects a range that is backwards or not a number", () => {
    expect(clamp(240, 220)).toBeNull();
    expect(clamp(Number.NaN, 220)).toBeNull();
  });

  it("rejects a range for a different part of the recording", () => {
    // Naming a stretch outside the scene is describing a different scene.
    expect(clamp(10, 22)).toBeNull();
  });
});

/**
 * Reading the recording's own clock from the finished video's.
 *
 * `mapThroughCuts` answers the forward question — where does this source moment
 * land once the cuts are applied. The filmstrip needs the reverse: the contact
 * sheet is indexed by source seconds, and the timeline draws it across a body
 * that has had two thirds of the recording removed.
 */
describe("source time under a cut", () => {
  const keeps = [
    { start: 0, end: 12 },
    { start: 40, end: 61 },
    { start: 90, end: 104 },
  ];

  it("is the identity when nothing was cut", () => {
    expect(sourceSecondsAt(37.2, [])).toBeCloseTo(37.2, 3);
  });

  it("reads straight through the first take", () => {
    expect(sourceSecondsAt(5, keeps)).toBeCloseTo(5, 3);
  });

  it("jumps the gap at a join", () => {
    // One frame past the end of take one is the start of take two, which is 40s
    // into the recording, not 12s.
    expect(sourceSecondsAt(12, keeps)).toBeCloseTo(40, 3);
    expect(sourceSecondsAt(13, keeps)).toBeCloseTo(41, 3);
  });

  it("keeps counting through later takes", () => {
    // 12 + 21 = 33s of body before the third take begins at 90s of source.
    expect(sourceSecondsAt(33, keeps)).toBeCloseTo(90, 3);
    expect(sourceSecondsAt(40, keeps)).toBeCloseTo(97, 3);
  });

  it("holds at the last frame rather than running off the end", () => {
    expect(sourceSecondsAt(999, keeps)).toBeCloseTo(104, 3);
    expect(sourceSecondsAt(-5, keeps)).toBeCloseTo(0, 3);
  });
});
