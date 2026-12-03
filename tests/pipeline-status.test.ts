import { describe, expect, it } from "vitest";
import { pipelineStepStates, pipelineSteps, type PipelineStep } from "@veyso/core";

/**
 * A spinner on a pipeline step is a claim that the worker is doing that step
 * right now. Getting it wrong is not cosmetic: a draft project that spins on
 * "Uploaded" tells the user to wait when in fact it is waiting on them.
 */

const states = (status: string, completed: PipelineStep[] = []) => pipelineStepStates(status, completed);

describe("pipeline step states", () => {
  it("shows nothing running for a draft project", () => {
    const result = states("draft");
    // Nothing has been uploaded and no job exists — every step is simply not
    // started, including the first one.
    expect(Object.values(result).every((state) => state === "pending")).toBe(true);
    expect(result.uploaded).toBe("pending");
  });

  it("marks the next step active once a job is queued", () => {
    expect(states("uploaded", ["uploaded"])["audio-extracted"]).toBe("active");
  });

  it("marks the next step active while processing", () => {
    const result = states("processing", ["uploaded", "audio-extracted"]);
    expect(result.uploaded).toBe("done");
    expect(result["audio-extracted"]).toBe("done");
    expect(result.transcribed).toBe("active");
    expect(result["script-generated"]).toBe("pending");
  });

  it("marks only the step that stalled as failed", () => {
    const result = states("failed", ["uploaded"]);
    expect(result.uploaded).toBe("done");
    expect(result["audio-extracted"]).toBe("failed");
    // Everything after the failure never ran; flagging it too would misreport
    // one failure as seven.
    expect(result.transcribed).toBe("pending");
  });

  it("never shows a spinner once the project is ready", () => {
    // A finished project can legitimately have skipped steps — no actions were
    // detected, or narration was unavailable — and those must not look live.
    const result = states("ready", ["uploaded", "audio-extracted", "transcribed", "timeline-built", "ready"]);
    expect(Object.values(result)).not.toContain("active");
    expect(result["actions-detected"]).toBe("pending");
    expect(result.ready).toBe("done");
  });

  it("shows every step done when all of them completed", () => {
    const result = states("completed", [...pipelineSteps]);
    expect(Object.values(result).every((state) => state === "done")).toBe(true);
  });

  it("covers every declared step", () => {
    expect(Object.keys(states("draft")).sort()).toEqual([...pipelineSteps].sort());
  });
});
