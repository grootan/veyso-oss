import { describe, expect, it } from "vitest";
import { readFrameJudgement, type FrameScore } from "@veyso/core";
import {
  findDeadStretches,
  keepsAfterFrameCuts,
  keepsForWindows,
  outsideStretches,
  planFrameCuts,
  removeStretches,
} from "@veyso/timeline";

/** One score per character: W waiting, S still, . neither, ? no answer. */
const scores = (pattern: string): FrameScore[] =>
  [...pattern].map((mark, at) => ({
    at,
    waiting: mark === "?" ? null : mark === "W" ? 0.95 : 0.05,
    still: mark === "?" ? null : mark === "S" ? 0.9 : 0.1,
  }));

describe("findDeadStretches", () => {
  it("joins waiting seconds into one stretch, trimmed at both ends", () => {
    // Seconds 2-7 cover 1.5-7.5, less 0.4 each end.
    const [stretch, ...rest] = findDeadStretches({ durationSeconds: 10, scores: scores("..WWWWWW..") });
    expect(rest).toHaveLength(0);
    expect(stretch.start).toBeCloseTo(1.9);
    expect(stretch.end).toBeCloseTo(7.1);
    expect(stretch.reason).toBe("waiting");
    expect(stretch.confidence).toBeCloseTo(0.95);
  });

  it("cuts a wait somebody talks over, but not a still screen somebody talks over", () => {
    const talking = [{ start: 0, end: 10 }];
    expect(findDeadStretches({ durationSeconds: 10, scores: scores("..WWWWWW.."), speech: talking })).toHaveLength(1);
    expect(findDeadStretches({ durationSeconds: 10, scores: scores("..SSSSSS.."), speech: talking })).toHaveLength(0);
  });

  it("cuts a still screen nobody talks over", () => {
    const [stretch] = findDeadStretches({ durationSeconds: 10, scores: scores("..SSSSSS..") });
    expect(stretch.reason).toBe("still");
  });

  it("never cuts the moments around a click", () => {
    // The click protects 4.6-6.6; seconds 2-4 before it survive as one 2.2s stretch.
    const stretches = findDeadStretches({ durationSeconds: 10, scores: scores("..WWWWWW.."), actions: [5] });
    expect(stretches).toHaveLength(1);
    expect(stretches[0].end).toBeLessThanOrEqual(4.6);
    expect(stretches.every((stretch) => stretch.end <= 4.6 || stretch.start >= 6.6)).toBe(true);
  });

  it("never cuts a pinned range", () => {
    expect(
      findDeadStretches({ durationSeconds: 10, scores: scores("..WWWWWW.."), pinned: [{ start: 3, end: 6 }] }),
    ).toHaveLength(0);
  });

  it("treats a second with no answer as not dead", () => {
    // Three seconds cover 3s and trim to 2.2s, so the two runs either side of
    // the unanswered second both survive, as separate stretches.
    expect(findDeadStretches({ durationSeconds: 10, scores: scores(".WWW?WWW..") })).toHaveLength(2);
  });

  it("drops a run too short to cut once trimmed", () => {
    expect(findDeadStretches({ durationSeconds: 8, scores: scores("..WW....") })).toEqual([]);
  });

  it("honours the threshold", () => {
    const soft: FrameScore[] = [...Array(8)].map((_, at) => ({ at, waiting: 0.4, still: 0.1 }));
    expect(findDeadStretches({ durationSeconds: 8, scores: soft })).toHaveLength(0);
    expect(findDeadStretches({ durationSeconds: 8, scores: soft, threshold: 0.35 })).toHaveLength(1);
  });

  it("treats threshold 0 as invalid and uses default", () => {
    const nulls: FrameScore[] = [...Array(8)].map((_, at) => ({ at, waiting: null, still: null }));
    expect(findDeadStretches({ durationSeconds: 8, scores: nulls, threshold: 0 })).toHaveLength(0);
  });

  it("treats threshold above 1 as invalid and uses default", () => {
    const strong: FrameScore[] = [...Array(8)].map((_, at) => ({ at, waiting: 0.95, still: 0.1 }));
    expect(findDeadStretches({ durationSeconds: 8, scores: strong, threshold: 7 })).toHaveLength(1);
  });

  it("never ends a stretch past the end of a recording whose last second is partial", () => {
    const [stretch] = findDeadStretches({ durationSeconds: 4.8, scores: scores("..WWWW") });
    expect(stretch.end).toBeCloseTo(4.4);
  });

  it("still cuts waits in a recording with no speech at all", () => {
    expect(findDeadStretches({ durationSeconds: 10, scores: scores("WWWWW....."), speech: [] })).toHaveLength(1);
  });
});

describe("planFrameCuts", () => {
  it("keeps everything outside the dead stretches, in the existing CutPlan shape", () => {
    const plan = planFrameCuts({ durationSeconds: 20, scores: scores("....WWWWWWWW........") });
    expect(plan.keeps).toEqual([
      { start: 0, end: expect.closeTo(3.9, 5) },
      { start: expect.closeTo(11.1, 5), end: 20 },
    ]);
    expect(plan.removedSeconds).toBeCloseTo(7.2);
    expect(plan.keptSeconds).toBeCloseTo(12.8);
    expect(plan.stretches).toHaveLength(1);
  });

  it("cuts nothing when the whole recording is one long wait", () => {
    const plan = planFrameCuts({ durationSeconds: 30, scores: scores("W".repeat(30)) });
    expect(plan.keeps).toEqual([{ start: 0, end: 30 }]);
    expect(plan.removedSeconds).toBe(0);
    expect(plan.stretches).toEqual([]);
  });
});

describe("removeStretches", () => {
  it("takes the stretches out of the keeps", () => {
    expect(removeStretches([{ start: 0, end: 10 }], [{ start: 2, end: 4 }])).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 10 },
    ]);
  });

  it("leaves keeps the stretches do not touch", () => {
    expect(removeStretches([{ start: 0, end: 2 }], [{ start: 5, end: 6 }])).toEqual([{ start: 0, end: 2 }]);
  });
});

describe("readFrameJudgement", () => {
  it("reads a saved judgement", () => {
    const saved = { version: 1, model: "gpt-6-luna", seconds: [{ at: 0, waiting: 0.1, still: null }] };
    expect(readFrameJudgement(saved)?.seconds).toHaveLength(1);
  });

  it("treats anything else as no scores, not as an error", () => {
    expect(readFrameJudgement(null)).toBeNull();
    expect(readFrameJudgement({ version: 2, seconds: [] })).toBeNull();
    expect(readFrameJudgement({ version: 1, model: "x", seconds: [{ at: 0, waiting: 7 }] })).toBeNull();
  });
});

describe("outsideStretches", () => {
  const stretches = [{ start: 10, end: 20 }];

  it("drops narration windows that would play over a removed wait", () => {
    const candidates = [
      { start: 0, end: 5, anchor: "a" },
      { start: 12, end: 16, anchor: "b" },
      { start: 19, end: 24, anchor: "c" },
    ];
    expect(outsideStretches(candidates, stretches).map((candidate) => candidate.anchor)).toEqual(["a"]);
  });

  it("keeps every window when all of them overlap, rather than leaving a scene with none", () => {
    const candidates = [{ start: 11, end: 15, anchor: "only" }];
    expect(outsideStretches(candidates, stretches)).toEqual(candidates);
  });
});

describe("keepsAfterFrameCuts", () => {
  it("removes the stretch from the keeps", () => {
    expect(keepsAfterFrameCuts([{ start: 0, end: 10 }], [{ start: 3, end: 6 }])).toEqual([
      { start: 0, end: 3 },
      { start: 6, end: 10 },
    ]);
  });

  it("drops a sliver left beside a removed stretch", () => {
    expect(keepsAfterFrameCuts([{ start: 0, end: 10 }], [{ start: 0.1, end: 6 }])).toEqual([{ start: 6, end: 10 }]);
  });

  it("leaves the keeps unchanged when there are no stretches", () => {
    const keeps = [
      { start: 0, end: 4 },
      { start: 5, end: 9 },
    ];
    expect(keepsAfterFrameCuts(keeps, [])).toEqual(keeps);
  });
});

describe("keepsForWindows", () => {
  const stretches = [{ start: 3, end: 6 }];

  it("takes frame stretches out of windows nobody pinned", () => {
    expect(keepsForWindows([{ start: 0, end: 10 }], stretches)).toEqual([
      { start: 0, end: 3 },
      { start: 6, end: 10 },
    ]);
  });

  it("keeps a pinned window whole, stretch and all, because a pin means this footage stays", () => {
    expect(
      keepsForWindows(
        [
          { start: 0, end: 2.5, pinned: true },
          { start: 2.5, end: 7, pinned: true },
          { start: 12, end: 20 },
        ],
        stretches,
      ),
    ).toEqual([
      { start: 0, end: 7 },
      { start: 12, end: 20 },
    ]);
  });

  it("keeps a pinned window inside a stretch that an unpinned window around it loses", () => {
    expect(
      keepsForWindows(
        [
          { start: 4, end: 5, pinned: true },
          { start: 0, end: 10 },
        ],
        stretches,
      ),
    ).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 5 },
      { start: 6, end: 10 },
    ]);
  });

  it("merges windows that meet, and changes nothing without stretches", () => {
    expect(
      keepsForWindows(
        [
          { start: 0, end: 4 },
          { start: 4, end: 9, pinned: true },
        ],
        [],
      ),
    ).toEqual([{ start: 0, end: 9 }]);
  });

  it("comes back empty when every window sits inside a removed stretch", () => {
    expect(keepsForWindows([{ start: 3.5, end: 5.5 }], stretches)).toEqual([]);
  });
});
