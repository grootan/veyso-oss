import { describe, expect, it } from "vitest";
import { chipText, jobHref, jobWords } from "../apps/web/src/lib/jobsMenu.js";

const job = (over = {}) => ({
  id: "j",
  projectId: "p",
  projectName: "Acme",
  type: "launch",
  status: "processing",
  step: null,
  progress: 0.4,
  label: null,
  eta: null,
  ...over,
});

describe("the jobs chip", () => {
  it("names one job and its time left", () => {
    expect(chipText([{ label: "German · Voicing the script", eta: { kind: "estimate", seconds: 100 } }])).toBe(
      "German · Voicing the script · 2 min left",
    );
  });

  it("names one job alone when it has no time left", () => {
    expect(chipText([{ label: "Translating", eta: null }])).toBe("Translating");
  });

  it("counts several and says when the next one lands", () => {
    expect(
      chipText([
        { label: "a", eta: { kind: "estimate", seconds: 420 } },
        { label: "b", eta: { kind: "estimate", seconds: 100 } },
        { label: "c", eta: { kind: "unknown" } },
      ]),
    ).toBe("3 in progress · next in 2 min");
  });

  it("reads an hour the way the rest of the app does", () => {
    expect(chipText([{ label: "Rendering", eta: { kind: "estimate", seconds: 3400 } }])).toBe("Rendering · ~1 hr left");
    expect(chipText([{ label: "Rendering", eta: { kind: "typical", seconds: 3400 } }])).toBe("Rendering · ~1 hr");
    expect(chipText([{ label: "Rendering", eta: { kind: "typical", seconds: 600 } }])).toBe("Rendering · ~10 min");
    expect(
      chipText([
        { label: "a", eta: { kind: "estimate", seconds: 3400 } },
        { label: "b", eta: null },
      ]),
    ).toBe("2 in progress · next in ~1 hr");
  });

  it("counts several without a guess when none has one", () => {
    expect(
      chipText([
        { label: "a", eta: { kind: "slow" } },
        { label: "b", eta: null },
      ]),
    ).toBe("2 in progress");
  });
});

describe("each job in the menu", () => {
  it("prefers the API's words, then the kind's, never the raw type", () => {
    expect(jobWords(job({ label: "Making v2 · Rendering the film" }))).toBe("Making v2 · Rendering the film");
    expect(jobWords(job({ type: "process" }))).toBe("Processing the recording");
    expect(jobWords(job({ type: "mystery" }))).toBe("Working");
  });

  it("links to where the work shows", () => {
    expect(jobHref({ projectId: "p1", type: "render" })).toBe("/projects/p1/render");
    expect(jobHref({ projectId: "p1", type: "language_voice" })).toBe("/projects/p1");
  });
});
