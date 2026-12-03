import { describe, expect, it } from "vitest";
import { fitCutsToNarration, mapThroughCuts, type NarratedScene } from "@veyso/timeline";

/**
 * Cutting a silent recording down to what the narration actually says.
 *
 * Silence-detection cannot do this: it needs speech to define silence against,
 * and a recording nobody spoke over is silence end to end. What such a project
 * does have is a script written from the picture — six scenes, each naming the
 * stretch it describes and each carrying a line that takes a known time to read.
 *
 * That is enough to reconcile the two. Keep, from each stretch, about as much
 * footage as its line takes to speak. The video then runs at the pace of the
 * voice instead of playing two minutes of screen under eleven seconds of talk.
 *
 * The numbers below are the real ones from project 3b80b7cd: 393.6s of footage
 * against 54.3s of narration.
 */
const REAL: NarratedScene[] = [
  { sourceStart: 0, sourceEnd: 20, narrationSeconds: 6.7 },
  { sourceStart: 20, sourceEnd: 75, narrationSeconds: 11.4 },
  { sourceStart: 75, sourceEnd: 115, narrationSeconds: 9.6 },
  { sourceStart: 115, sourceEnd: 165, narrationSeconds: 7.8 },
  { sourceStart: 165, sourceEnd: 300, narrationSeconds: 11.7 },
  { sourceStart: 300, sourceEnd: 393.6, narrationSeconds: 7.1 },
];

const total = (plan: { keeps: { start: number; end: number }[] }) =>
  plan.keeps.reduce((sum, keep) => sum + (keep.end - keep.start), 0);

describe("fitting the cut to the narration", () => {
  it("brings a six-minute recording down to the length of its own script", () => {
    const plan = fitCutsToNarration(REAL, 393.6);
    // 54.3s of speech plus a little air per scene, not 393.6s of footage.
    expect(total(plan)).toBeGreaterThan(54);
    expect(total(plan)).toBeLessThan(80);
    expect(plan.removedSeconds).toBeGreaterThan(310);
  });

  it("starts every kept stretch where its scene starts", () => {
    const plan = fitCutsToNarration(REAL, 393.6);
    // Anchored, not centred: the line describes what happens at the start of
    // the stretch, so that is the frame it has to be heard over.
    for (const scene of REAL) {
      expect(plan.keeps.some((keep) => Math.abs(keep.start - scene.sourceStart) < 0.01)).toBe(true);
    }
  });

  it("keeps each scene on screen for at least as long as its line", () => {
    const plan = fitCutsToNarration(REAL, 393.6);
    for (const scene of REAL) {
      const keep = plan.keeps.find((candidate) => Math.abs(candidate.start - scene.sourceStart) < 0.01)!;
      expect(keep.end - keep.start).toBeGreaterThanOrEqual(scene.narrationSeconds);
    }
  });

  it("lands each line at the start of its own footage once the cut is applied", () => {
    const plan = fitCutsToNarration(REAL, 393.6);
    // Where the narration ends up on the shortened clock, and where the footage
    // it describes ends up, have to be the same instant — that is what "in
    // sync" means, and it is the whole point of the exercise.
    let expected = 0;
    for (const scene of REAL) {
      expect(mapThroughCuts(scene.sourceStart, plan.keeps)).toBeCloseTo(expected, 1);
      const keep = plan.keeps.find((candidate) => Math.abs(candidate.start - scene.sourceStart) < 0.01)!;
      expected += keep.end - keep.start;
    }
  });

  it("never keeps more of a scene than the scene has", () => {
    // A short stretch with a long line cannot be stretched; it keeps what it has.
    const tight: NarratedScene[] = [{ sourceStart: 0, sourceEnd: 4, narrationSeconds: 30 }];
    const plan = fitCutsToNarration(tight, 4);
    expect(plan.keeps).toEqual([{ start: 0, end: 4 }]);
  });

  it("leaves a recording alone when its narration already fills it", () => {
    const dense: NarratedScene[] = [
      { sourceStart: 0, sourceEnd: 30, narrationSeconds: 29 },
      { sourceStart: 30, sourceEnd: 60, narrationSeconds: 29 },
    ];
    const plan = fitCutsToNarration(dense, 60);
    expect(plan.removedSeconds).toBeLessThan(3);
  });

  it("merges stretches that meet, so the cut does not stutter", () => {
    const touching: NarratedScene[] = [
      { sourceStart: 0, sourceEnd: 10, narrationSeconds: 10 },
      { sourceStart: 10, sourceEnd: 20, narrationSeconds: 10 },
    ];
    expect(fitCutsToNarration(touching, 20).keeps).toEqual([{ start: 0, end: 20 }]);
  });

  it("returns nothing to cut when there is no script to cut against", () => {
    expect(fitCutsToNarration([], 393.6).keeps).toEqual([]);
  });
});
