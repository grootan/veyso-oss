import { describe, expect, it } from "vitest";
import { clampThroughCuts, mapThroughCuts, planCuts, survivesCuts } from "@veyso/timeline";

/**
 * Auto-cut decides what a viewer never sees. The bias is deliberate: keeping a
 * dull second costs the viewer a second, whereas cutting a needed one costs
 * them the point of the video, so every case here checks the conservative side.
 */
describe("planCuts", () => {
  it("removes a long dead stretch between two spoken parts", () => {
    const plan = planCuts({
      durationSeconds: 60,
      speech: [
        { start: 1, end: 8 },
        { start: 40, end: 50 },
      ],
    });

    expect(plan.keeps).toHaveLength(2);
    expect(plan.removedSeconds).toBeGreaterThan(25);
    // The handle means a cut never lands on the first or last syllable.
    expect(plan.keeps[0].start).toBeLessThan(1);
    expect(plan.keeps[0].end).toBeGreaterThan(8);
  });

  it("leaves short pauses alone", () => {
    const plan = planCuts({
      durationSeconds: 20,
      speech: [
        { start: 0, end: 8 },
        { start: 9, end: 18 },
      ],
    });

    // A one-second breath is not worth a cut; cutting it looks twitchy.
    expect(plan.keeps).toHaveLength(1);
  });

  it("keeps what happens just after a click, not just the click", () => {
    const plan = planCuts({ durationSeconds: 30, actions: [10] });
    const [keep] = plan.keeps;

    // The result of an interaction is the interesting part, and it arrives
    // after the pointer goes down.
    expect(keep.start).toBeCloseTo(9.6, 1);
    expect(keep.end).toBeCloseTo(11.6, 1);
  });

  it("keeps everything when there is nothing to go on", () => {
    const plan = planCuts({ durationSeconds: 42 });
    expect(plan.keeps).toEqual([{ start: 0, end: 42 }]);
    expect(plan.removedSeconds).toBe(0);
  });
});

describe("mapping times through cuts", () => {
  const keeps = [
    { start: 0, end: 10 },
    { start: 30, end: 40 },
  ];

  it("shifts a later moment back by everything removed before it", () => {
    expect(mapThroughCuts(5, keeps)).toBe(5);
    expect(mapThroughCuts(30, keeps)).toBe(10);
    expect(mapThroughCuts(35, keeps)).toBe(15);
  });

  it("reports a moment inside a cut as gone", () => {
    // The caller has to choose: an action here should vanish with the footage,
    // which it cannot do if this silently returns a nearby time.
    expect(mapThroughCuts(20, keeps)).toBeNull();
  });

  it("snaps to the boundary when clamping instead", () => {
    expect(clampThroughCuts(20, keeps)).toBe(10);
    expect(clampThroughCuts(99, keeps)).toBe(20);
  });
});

describe("survivesCuts", () => {
  const keeps = [
    { start: 0, end: 10 },
    { start: 30, end: 40 },
  ];

  it("keeps a scene wholly inside a kept range", () => {
    expect(survivesCuts(2, 8, keeps)).toBe(true);
  });

  it("keeps a scene straddling a cut, which still has material on screen", () => {
    // The reason scenes are clamped rather than dropped: a line spoken across
    // a boundary still has footage behind part of it.
    expect(survivesCuts(8, 32, keeps)).toBe(true);
  });

  it("drops a scene whose material was removed entirely", () => {
    // The bug this exists for. Clamping such a scene snapped it to the cut
    // boundary, where it survived at near-zero length still carrying its words
    // and its voice clip — narration bunched at a cut, describing footage that
    // is gone.
    expect(survivesCuts(14, 22, keeps)).toBe(false);
  });

  it("drops a scene that ends exactly where a removed stretch begins", () => {
    expect(survivesCuts(12, 20, keeps)).toBe(false);
  });

  it("keeps everything when nothing was cut", () => {
    expect(survivesCuts(14, 22, [])).toBe(true);
  });

  it("keeps a zero-length scene sitting inside kept material", () => {
    expect(survivesCuts(5, 5, keeps)).toBe(true);
  });

  it("drops a zero-length scene sitting in a removed stretch", () => {
    expect(survivesCuts(20, 20, keeps)).toBe(false);
  });
});
