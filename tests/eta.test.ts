import { describe, expect, it } from "vitest";
import { EMPTY_TYPICAL, estimateRemaining, etaLabel, etaShort, jobLabel, typicalSecondsFor } from "@veyso/core";

const MIN = 60_000;
const at = (over: Partial<Parameters<typeof estimateRemaining>[0]> = {}) =>
  estimateRemaining({ progress: 0, startedAt: 0, lastProgressAt: 0, now: 0, typicalSeconds: 600, ...over });

describe("typical seconds", () => {
  it("falls back to the fixed table without history", () => {
    expect(typicalSecondsFor("launch", EMPTY_TYPICAL, null)).toBe(600);
    expect(typicalSecondsFor("translate", EMPTY_TYPICAL, null)).toBe(60);
    expect(typicalSecondsFor("language_voice", EMPTY_TYPICAL, null)).toBe(120);
    expect(typicalSecondsFor("process", EMPTY_TYPICAL, null)).toBe(180);
  });

  it("makes a render as long as its video without history, and unknown without a length", () => {
    expect(typicalSecondsFor("render", EMPTY_TYPICAL, 90)).toBe(90);
    expect(typicalSecondsFor("render", EMPTY_TYPICAL, null)).toBeNull();
  });

  it("scales processing and renders by the video's length", () => {
    const typical = { seconds: {}, perVideoSecond: { process: 0.5, render: 2 } };
    expect(typicalSecondsFor("process", typical, 300)).toBe(150);
    expect(typicalSecondsFor("render", typical, 30)).toBe(60);
  });

  it("uses history for the fixed kinds", () => {
    expect(typicalSecondsFor("launch", { seconds: { launch: 420 }, perVideoSecond: {} }, null)).toBe(420);
  });

  it("treats a rate of nothing as unknown rather than instant", () => {
    const zero = { seconds: { launch: 0 }, perVideoSecond: { process: 0, render: 0 } };
    expect(typicalSecondsFor("render", zero, 30)).toBeNull();
    expect(typicalSecondsFor("process", zero, 30)).toBeNull();
    expect(typicalSecondsFor("launch", zero, null)).toBeNull();
    expect(typicalSecondsFor("render", { seconds: {}, perVideoSecond: { render: Number.NaN } }, 30)).toBeNull();
  });

  it("knows nothing about a kind it has no number for", () => {
    expect(typicalSecondsFor("thumbnail", EMPTY_TYPICAL, null)).toBeNull();
  });
});

describe("estimating", () => {
  it("shows the typical duration before 15%", () => {
    expect(at({ progress: 0.05, now: 1 * MIN, lastProgressAt: 1 * MIN })).toEqual({ kind: "typical", seconds: 600 });
  });

  it("shows the typical duration for a job not started yet", () => {
    expect(at({ startedAt: null, now: 50 * MIN })).toEqual({ kind: "typical", seconds: 600 });
  });

  it("is unknown with no typical and no start", () => {
    expect(at({ startedAt: null, typicalSeconds: null })).toEqual({ kind: "unknown" });
  });

  it("blends pace and typical by progress from 15%", () => {
    // 50% after 4 minutes: pace says 240 s left, typical says 600 - 240 = 360 s; weight 0.5.
    expect(at({ progress: 0.5, now: 4 * MIN, lastProgressAt: 4 * MIN })).toEqual({ kind: "estimate", seconds: 300 });
  });

  it("trusts pace alone once past the typical time", () => {
    // 80% after 12 minutes: pace 180 s; typical is spent.
    expect(at({ progress: 0.8, now: 12 * MIN, lastProgressAt: 12 * MIN })).toEqual({ kind: "estimate", seconds: 180 });
  });

  it("calls a job slow once it has stopped reporting", () => {
    // Window is max(120 s, 600/3 = 200 s).
    expect(at({ progress: 0.5, now: 5 * MIN, lastProgressAt: 5 * MIN - 199_000 }).kind).toBe("estimate");
    expect(at({ progress: 0.5, now: 5 * MIN, lastProgressAt: 5 * MIN - 201_000 })).toEqual({ kind: "slow" });
  });

  it("uses a two-minute floor for the stall window on short jobs", () => {
    const short = (gap: number) =>
      estimateRemaining({ progress: 0.5, startedAt: 0, now: 60_000, lastProgressAt: 60_000 - gap, typicalSeconds: 60 });
    expect(short(119_000).kind).toBe("estimate");
    expect(short(121_000)).toEqual({ kind: "slow" });
  });

  it("calls a job slow beyond three times typical", () => {
    expect(at({ progress: 0.9, now: 31 * MIN, lastProgressAt: 31 * MIN })).toEqual({ kind: "slow" });
  });

  it("calls a job stuck at the start slow once the typical time has passed", () => {
    expect(at({ progress: 0, now: 11 * MIN, lastProgressAt: 11 * MIN })).toEqual({ kind: "slow" });
  });

  it("calls a job slow when it has barely moved by the typical time", () => {
    // 2% after 11 minutes: a pace from so little would promise hours.
    expect(at({ progress: 0.02, now: 11 * MIN, lastProgressAt: 11 * MIN })).toEqual({ kind: "slow" });
    const translate = estimateRemaining({
      progress: 0.05,
      startedAt: 0,
      now: 61_000,
      lastProgressAt: 61_000,
      typicalSeconds: 60,
    });
    expect(translate).toEqual({ kind: "slow" });
  });

  it("says nothing is left at 100%", () => {
    expect(at({ progress: 1, now: 5 * MIN, lastProgressAt: 5 * MIN })).toEqual({ kind: "estimate", seconds: 0 });
  });
});

describe("the words", () => {
  it("rounds minutes up and never counts seconds", () => {
    expect(etaLabel({ kind: "estimate", seconds: 0 })).toBe("Less than a minute left");
    expect(etaLabel({ kind: "estimate", seconds: 59 })).toBe("Less than a minute left");
    expect(etaLabel({ kind: "estimate", seconds: 60 })).toBe("About a minute left");
    expect(etaLabel({ kind: "estimate", seconds: 61 })).toBe("About 2 minutes left");
    expect(etaLabel({ kind: "estimate", seconds: 54 * 60 })).toBe("About 54 minutes left");
    expect(etaLabel({ kind: "estimate", seconds: 55 * 60 })).toBe("About an hour left");
    expect(etaLabel({ kind: "estimate", seconds: 3 * 3600 })).toBe("About an hour left");
  });

  it("says what is usual before it can measure", () => {
    expect(etaLabel({ kind: "typical", seconds: 540 })).toBe("Usually about 9 minutes");
    expect(etaLabel({ kind: "typical", seconds: 50 })).toBe("Usually about a minute");
    expect(etaLabel({ kind: "typical", seconds: 3600 })).toBe("Usually about an hour");
  });

  it("owns up to slowness and says nothing when it does not know", () => {
    expect(etaLabel({ kind: "slow" })).toBe("Taking longer than usual");
    expect(etaLabel({ kind: "unknown" })).toBeNull();
    expect(etaLabel(null)).toBeNull();
  });

  it("has a short form for the menu", () => {
    expect(etaShort({ kind: "estimate", seconds: 30 })).toBe("<1 min left");
    expect(etaShort({ kind: "estimate", seconds: 100 })).toBe("2 min left");
    expect(etaShort({ kind: "typical", seconds: 540 })).toBe("~9 min");
    expect(etaShort({ kind: "slow" })).toBe("Slow");
    expect(etaShort({ kind: "unknown" })).toBeNull();
  });
});

describe("job labels", () => {
  it("names each kind and its steps in plain words", () => {
    expect(jobLabel("process", "transcribed")).toBe("Processing the recording");
    expect(jobLabel("launch", "writing")).toBe("Writing the film");
    expect(jobLabel("launch", "rendering")).toBe("Rendering the film");
    expect(jobLabel("translate", "translating")).toBe("Translating");
    expect(jobLabel("language_voice", "voicing")).toBe("Voicing the script");
    expect(jobLabel("language_voice", "drawing")).toBe("Redrawing every word on screen");
    expect(jobLabel("language_voice", "storing")).toBe("Finishing");
    expect(jobLabel("render", "rendering")).toBe("Rendering the video");
  });

  it("falls back to the kind's own label for a step it does not know", () => {
    expect(jobLabel("language_voice", null)).toBe("Voicing the script");
    expect(jobLabel("launch", "something-new")).toBe("Making the launch video");
  });

  it("has no words for cosmetic work", () => {
    expect(jobLabel("thumbnail", null)).toBeNull();
  });
});
