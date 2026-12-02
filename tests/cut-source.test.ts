import { describe, expect, it } from "vitest";
import { buildTimeline } from "@veyso/timeline";
import { frameCutsAvailable, readCutSourceSetting as readCutSourceFromCore, voiceSwitchRecuts } from "@veyso/core";
import {
  chooseCutSource,
  cutPlanToStore,
  frameThreshold,
  originalVoiceOn,
  readCutSourceSetting,
} from "../apps/worker/src/cut-source.js";

describe("frameThreshold", () => {
  it("reads a probability and ignores anything else", () => {
    expect(frameThreshold({ CUT_DECISION_THRESHOLD: "0.4" })).toBe(0.4);
    expect(frameThreshold({ CUT_DECISION_THRESHOLD: "7" })).toBeUndefined();
    expect(frameThreshold({ CUT_DECISION_THRESHOLD: "" })).toBeUndefined();
    expect(frameThreshold({})).toBeUndefined();
  });
});

const saved = { version: 1, model: "gpt-6-luna", seconds: [{ at: 0, waiting: 0.9, still: 0.1 }] };

describe("readCutSourceSetting", () => {
  it("is transcript when unset or blank", () => {
    expect(readCutSourceSetting({})).toBe("transcript");
    expect(readCutSourceSetting({ CUT_SOURCE: " " })).toBe("transcript");
  });

  it("reads frames and transcript, ignoring case and space", () => {
    expect(readCutSourceSetting({ CUT_SOURCE: " Frames " })).toBe("frames");
    expect(readCutSourceSetting({ CUT_SOURCE: "transcript" })).toBe("transcript");
  });

  it("refuses anything else rather than guessing", () => {
    expect(() => readCutSourceSetting({ CUT_SOURCE: "frame" })).toThrow(/frames or transcript/);
  });
});

describe("chooseCutSource", () => {
  it("uses frames when switched on, scored, and the voice is off", () => {
    expect(chooseCutSource({ setting: "frames", frameJudgement: saved, voiceOn: false }).source).toBe("frames");
  });

  it("uses the transcript when switched off", () => {
    expect(chooseCutSource({ setting: "transcript", frameJudgement: saved, voiceOn: false })).toEqual({
      source: "transcript",
      reason: "CUT_SOURCE is transcript",
    });
  });

  it("uses the transcript when there are no usable scores", () => {
    expect(chooseCutSource({ setting: "frames", frameJudgement: null, voiceOn: false }).reason).toMatch(
      /no frame scores/,
    );
    expect(chooseCutSource({ setting: "frames", frameJudgement: { version: 9 }, voiceOn: false }).source).toBe(
      "transcript",
    );
  });

  it("uses the transcript while the original voice is on, so sentences are never chopped", () => {
    expect(chooseCutSource({ setting: "frames", frameJudgement: saved, voiceOn: true }).reason).toMatch(/voice is on/);
  });
});

describe("originalVoiceOn", () => {
  const body = { assetKey: "a.mp4", duration: 20, audioAssetKey: "a.mp3" };
  const narrated = {
    scenes: [{ id: "s1", script: "Hi", sourceStart: 0, sourceEnd: 4 }],
    voiceClips: [{ sceneId: "s1", assetKey: "v.mp3", duration: 2 }],
  };

  it("is off before there is a timeline, because narration mutes the original by default", () => {
    expect(originalVoiceOn(undefined)).toBe(false);
  });

  it("follows the original track", () => {
    expect(originalVoiceOn(buildTimeline({ body, ...narrated }).timeline)).toBe(false);
    expect(
      originalVoiceOn(buildTimeline({ body: { ...body, originalAudio: { enabled: true } }, ...narrated }).timeline),
    ).toBe(true);
  });
});

describe("cutPlanToStore", () => {
  const windows = [{ sceneId: "s1", start: 2, end: 9, pinned: true }];
  const cut = {
    keeps: [
      { start: 0, end: 5 },
      { start: 8, end: 20 },
    ],
    keptSeconds: 17,
    removedSeconds: 3,
  };
  const tiny = { keeps: [{ start: 0, end: 19.5 }], keptSeconds: 19.5, removedSeconds: 0.5 };

  it("stores a plan that removes a second or more as it is, whoever asked", () => {
    expect(cutPlanToStore(cut, { voiceSwitch: false, durationSeconds: 20, decidedBy: "frames" })).toBe(cut);
    expect(cutPlanToStore(cut, { voiceSwitch: true, durationSeconds: 20, decidedBy: "frames" })).toBe(cut);
  });

  it("clears the plan when the upload or the Auto-cut button finds too little to cut", () => {
    expect(cutPlanToStore(tiny, { voiceSwitch: false, durationSeconds: 20, decidedBy: "transcript" })).toBeNull();
    expect(cutPlanToStore(null, { voiceSwitch: false, durationSeconds: 20, decidedBy: "transcript" })).toBeNull();
  });

  it("keeps auto-cut on through a voice switch that leaves little to cut, carrying the windows and their pins", () => {
    expect(cutPlanToStore(tiny, { voiceSwitch: true, durationSeconds: 20, decidedBy: "transcript", windows })).toEqual({
      keeps: [{ start: 0, end: 20 }],
      keptSeconds: 20,
      removedSeconds: 0,
      decidedBy: "transcript",
      windows,
    });
  });

  it("keeps auto-cut on through a voice switch on a silent recording, where nothing is planned at all", () => {
    expect(cutPlanToStore(null, { voiceSwitch: true, durationSeconds: 20, decidedBy: "transcript" })).toEqual({
      keeps: [{ start: 0, end: 20 }],
      keptSeconds: 20,
      removedSeconds: 0,
      decidedBy: "transcript",
    });
  });

  it("clears rather than store a keep with no length when the duration is unknown", () => {
    expect(cutPlanToStore(null, { voiceSwitch: true, durationSeconds: 0, decidedBy: "frames" })).toBeNull();
  });
});

describe("CUT_SOURCE in @veyso/core", () => {
  it("is the same reader the worker uses", () => {
    expect(readCutSourceFromCore).toBe(readCutSourceSetting);
  });
});

describe("frameCutsAvailable", () => {
  it("needs frames switched on and a readable judgement", () => {
    expect(frameCutsAvailable(saved, { CUT_SOURCE: "frames" })).toBe(true);
    expect(frameCutsAvailable(saved, {})).toBe(false);
    expect(frameCutsAvailable(saved, { CUT_SOURCE: "transcript" })).toBe(false);
    expect(frameCutsAvailable({ version: 9 }, { CUT_SOURCE: "frames" })).toBe(false);
    expect(frameCutsAvailable(null, { CUT_SOURCE: "frames" })).toBe(false);
  });

  it("reads a bad CUT_SOURCE as not frames rather than throwing in a request", () => {
    expect(frameCutsAvailable(saved, { CUT_SOURCE: "frame" })).toBe(false);
  });
});

describe("voiceSwitchRecuts", () => {
  const cutPlan = { keeps: [{ start: 0, end: 10 }], keptSeconds: 10, removedSeconds: 2 };

  it("re-plans only a cut project whose cuts can come from frames", () => {
    expect(voiceSwitchRecuts({ cutPlan, frameJudgement: saved }, { CUT_SOURCE: "frames" })).toBe(true);
  });

  it("leaves everything alone once frames are switched off, scores or not", () => {
    expect(voiceSwitchRecuts({ cutPlan, frameJudgement: saved }, { CUT_SOURCE: "transcript" })).toBe(false);
    expect(voiceSwitchRecuts({ cutPlan, frameJudgement: saved }, {})).toBe(false);
    expect(voiceSwitchRecuts({ cutPlan, frameJudgement: saved }, { CUT_SOURCE: "nonsense" })).toBe(false);
  });

  it("leaves an uncut project, or one with unreadable scores, alone", () => {
    expect(voiceSwitchRecuts({ cutPlan: null, frameJudgement: saved }, { CUT_SOURCE: "frames" })).toBe(false);
    expect(voiceSwitchRecuts({ cutPlan, frameJudgement: { version: 9 } }, { CUT_SOURCE: "frames" })).toBe(false);
  });
});
