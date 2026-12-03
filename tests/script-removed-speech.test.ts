import { describe, expect, it } from "vitest";
import { buildScriptPrompt } from "@veyso/providers";
import { splitByCut } from "../apps/worker/src/cut-source.js";

const base = {
  projectName: "Demo",
  transcript: { text: "Click create.", segments: [{ start: 0, end: 2, text: "Click create." }] },
};

describe("buildScriptPrompt with removed speech", () => {
  it("offers lines said over removed footage as background, in their own section", () => {
    const prompt = buildScriptPrompt({
      ...base,
      removedSpeech: [{ start: 40, end: 43, text: "You can close this page while it processes." }],
    });
    expect(prompt).toMatch(/said over footage that has been cut/i);
    expect(prompt).toContain('"You can close this page while it processes."');
    expect(prompt.indexOf("Transcript with timestamps:")).toBeLessThan(prompt.indexOf("You can close this page"));
  });

  it("adds nothing when there is none", () => {
    expect(buildScriptPrompt(base)).not.toMatch(/footage that has been cut/i);
  });
});

describe("splitByCut", () => {
  const segments = [
    { start: 0, end: 2, text: "kept" },
    { start: 30, end: 33, text: "over the wait" },
  ];

  it("splits around a frame cut", () => {
    const plan = { keeps: [{ start: 0, end: 20 }], decidedBy: "frames" };
    expect(splitByCut(segments, plan)).toEqual({ kept: [segments[0]], removed: [segments[1]] });
  });

  it("removes nothing for a transcript cut, which already keeps every word", () => {
    const plan = { keeps: [{ start: 0, end: 20 }], decidedBy: "model" };
    expect(splitByCut(segments, plan).removed).toEqual([]);
  });

  it("keeps everything when there is no cut", () => {
    expect(splitByCut(segments, null)).toEqual({ kept: segments, removed: [] });
  });
});
