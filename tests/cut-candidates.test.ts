import { describe, expect, it } from "vitest";
import { findCutCandidates, planCutsFromCandidates } from "@veyso/timeline";

/**
 * Candidate-based cutting exists because the free-form version could name any
 * range at all, and on a real recording it named the wrong side of every
 * boundary — removing speech while leaving both long silences intact.
 *
 * Here the arithmetic decides *what could* be cut and the model only decides
 * *which of those to take*, so a range containing speech is not something the
 * model can ask for. These tests are that guarantee.
 */
describe("findCutCandidates", () => {
  it("finds the dead stretch between two spoken parts", () => {
    const candidates = findCutCandidates({
      durationSeconds: 60,
      speech: [
        { start: 1, end: 8 },
        { start: 40, end: 50 },
      ],
    });

    expect(candidates).toHaveLength(2);
    // Between the two, with a handle kept either side of the speech.
    expect(candidates[0].start).toBeGreaterThan(8);
    expect(candidates[0].end).toBeLessThan(40);
    // And the tail after the last word.
    expect(candidates[1].start).toBeGreaterThan(50);
  });

  it("never proposes a stretch that contains speech", () => {
    const speech = [
      { start: 0, end: 10 },
      { start: 12, end: 40 },
    ];
    const candidates = findCutCandidates({ durationSeconds: 60, speech });

    for (const candidate of candidates) {
      for (const said of speech) {
        expect(candidate.start >= said.end || candidate.end <= said.start).toBe(true);
      }
    }
  });

  it("never proposes a stretch that contains an interaction", () => {
    const candidates = findCutCandidates({
      durationSeconds: 60,
      speech: [{ start: 0, end: 5 }],
      actions: [30],
    });

    for (const candidate of candidates) {
      expect(candidate.start > 30 || candidate.end < 30).toBe(true);
    }
  });

  it("ignores pauses too short to be worth cutting", () => {
    const candidates = findCutCandidates({
      durationSeconds: 20,
      speech: [
        { start: 0, end: 8 },
        { start: 9, end: 20 },
      ],
    });

    expect(candidates).toHaveLength(0);
  });

  it("gives each candidate a stable id and its duration", () => {
    const candidates = findCutCandidates({
      durationSeconds: 60,
      speech: [
        { start: 1, end: 8 },
        { start: 40, end: 50 },
      ],
    });

    expect(candidates[0].id).toBe("gap_01");
    expect(candidates[1].id).toBe("gap_02");
    expect(candidates[0].duration).toBeCloseTo(candidates[0].end - candidates[0].start, 3);
  });

  it("has nothing to offer when there is no signal at all", () => {
    expect(findCutCandidates({ durationSeconds: 60 })).toEqual([]);
  });
});

describe("planCutsFromCandidates", () => {
  const candidates = () =>
    findCutCandidates({
      durationSeconds: 60,
      speech: [
        { start: 1, end: 8 },
        { start: 40, end: 50 },
      ],
    });

  it("removes only the candidates that were chosen", () => {
    const all = candidates();
    const plan = planCutsFromCandidates({
      durationSeconds: 60,
      candidates: all,
      removeIds: [all[0].id],
    });

    expect(plan.removedSeconds).toBeGreaterThan(25);
    // The tail was offered and not taken, so it survives.
    expect(plan.keeps[plan.keeps.length - 1].end).toBe(60);
  });

  it("keeps everything when nothing was chosen", () => {
    const plan = planCutsFromCandidates({
      durationSeconds: 60,
      candidates: candidates(),
      removeIds: [],
    });

    expect(plan.keeps).toEqual([{ start: 0, end: 60 }]);
    expect(plan.removedSeconds).toBe(0);
  });

  it("ignores an id that was never offered", () => {
    // A model naming something outside the list is describing a recording it
    // was not given. There is nothing to salvage, so it is dropped.
    const plan = planCutsFromCandidates({
      durationSeconds: 60,
      candidates: candidates(),
      removeIds: ["gap_99"],
    });

    expect(plan.removedSeconds).toBe(0);
  });

  it("never removes a stretch the user pinned", () => {
    const all = candidates();
    const plan = planCutsFromCandidates({
      durationSeconds: 60,
      candidates: all,
      removeIds: all.map((candidate) => candidate.id),
      pinned: [{ start: 20, end: 30 }],
    });

    expect(plan.keeps.some((range) => range.start <= 20 && range.end >= 30)).toBe(true);
  });

  it("refuses a plan that would leave no video at all", () => {
    const all = findCutCandidates({ durationSeconds: 10, speech: [{ start: 0, end: 0.2 }] });
    const plan = planCutsFromCandidates({
      durationSeconds: 10,
      candidates: all,
      removeIds: all.map((candidate) => candidate.id),
    });

    expect(plan.keeps).toEqual([{ start: 0, end: 10 }]);
    expect(plan.removedSeconds).toBe(0);
  });
});

/**
 * The recording this whole change came from.
 *
 * Its plan removed 12.06s and 8.92s of *narration* while leaving a 25.06s and a
 * 12.02s silence untouched — the wrong side of both boundaries. These are the
 * real timings, so the guarantee is checked against the failure rather than
 * against a sketch of it.
 */
describe("the recording that started this", () => {
  const DURATION = 144.157521;
  const speech = [
    { start: 0, end: 6.72 },
    { start: 7.24, end: 10.94 },
    { start: 11.72, end: 22.68 },
    { start: 23.4, end: 27.26 },
    { start: 27.26, end: 30.98 },
    { start: 30.98, end: 33 },
    { start: 33.18, end: 36 },
    { start: 36.34, end: 38.9 },
    { start: 39.14, end: 42.86 },
    { start: 44.96, end: 48.8 },
    { start: 49.02, end: 53 },
    { start: 53.14, end: 55.96 },
    { start: 55.96, end: 59 },
    { start: 59.6, end: 62.16 },
    { start: 62.16, end: 63.9 },
    { start: 64.14, end: 67.56 },
    { start: 68.96, end: 72.12 },
    { start: 72.12, end: 84.18 },
    { start: 109.24, end: 111.64 },
    { start: 112.18, end: 115.74 },
    { start: 115.74, end: 118.16 },
    { start: 130.18, end: 134.02 },
    { start: 134.04, end: 135.68 },
    { start: 136, end: 137.96 },
    { start: 138.4, end: 141.6 },
  ];
  // Both inferred from vision; the recorder captured no clicks or keystrokes.
  const actions = [130.692, 142.408];

  it("offers exactly the two long silences", () => {
    const candidates = findCutCandidates({ durationSeconds: DURATION, speech, actions });

    expect(candidates).toHaveLength(2);
    expect(candidates[0].start).toBeCloseTo(84.58, 1);
    expect(candidates[0].end).toBeCloseTo(108.84, 1);
    expect(candidates[1].start).toBeCloseTo(118.56, 1);
    expect(candidates[1].end).toBeCloseTo(129.78, 1);
  });

  it("cannot offer either stretch that was wrongly removed", () => {
    // 72.12-84.18 and 109.24-118.16 are spoken. Under the old free-form
    // planner the model named both and nothing stopped it.
    const candidates = findCutCandidates({ durationSeconds: DURATION, speech, actions });

    for (const wrong of [
      { start: 72.12, end: 84.18 },
      { start: 109.24, end: 118.16 },
    ]) {
      expect(candidates.some((c) => c.start < wrong.end && c.end > wrong.start)).toBe(false);
    }
  });

  it("removes 35s of dead air when the model takes both", () => {
    const candidates = findCutCandidates({ durationSeconds: DURATION, speech, actions });
    const plan = planCutsFromCandidates({
      durationSeconds: DURATION,
      candidates,
      removeIds: candidates.map((c) => c.id),
    });

    // Against the 20.98s of narration the old planner removed instead.
    expect(plan.removedSeconds).toBeGreaterThan(34);
    expect(plan.keeps).toHaveLength(3);
  });

  it("leaves the 2.1s pause alone — cutting it would read as a stutter", () => {
    const candidates = findCutCandidates({ durationSeconds: DURATION, speech, actions });

    expect(candidates.some((c) => c.start > 42 && c.end < 45)).toBe(false);
  });
});
