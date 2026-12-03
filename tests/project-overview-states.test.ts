import { describe, expect, it } from "vitest";
import { handsOverToEditor, pipelineSummary } from "../apps/web/src/lib/pipeline.js";

/**
 * Every project status has to lead somewhere.
 *
 * The overview screen is a chain of conditionals — an upload in flight, a
 * recorder being waited on, a pipeline summary, a hand-over to the editor — and
 * a status that matches none of them used to render an empty page under a
 * status pill. `rendering` was exactly that: the summary covers `processing`
 * and `uploaded` only, the hand-over covered `ready` and `completed` only, so
 * clicking a project that happened to be rendering opened a screen with a
 * heading, the word "Rendering", and nothing else — no route to the editor.
 *
 * This is the shape of that bug rather than the screen itself: for every status
 * the schema can produce, something must claim it.
 */

/** Mirrors `enum ProjectStatus` in prisma/schema.prisma. */
const ALL_STATUSES = ["draft", "uploaded", "processing", "ready", "rendering", "completed", "failed"] as const;

// Not a copy of the rule — the rule itself, the one the screen calls. A copy
// here would have passed just as happily against the code that produced the
// empty page.

/** The states the screen speaks to itself rather than passing on. */
const HANDLED_ON_THE_PAGE = new Set(["draft", "failed"]);

const statusFor = (status: string) =>
  ({ id: "p", status, step: null, progress: 0, error: null, completedSteps: [] }) as never;

describe("every project status leads somewhere", () => {
  for (const status of ALL_STATUSES) {
    it(`${status} is claimed by something`, () => {
      const claimed =
        handsOverToEditor(status) || HANDLED_ON_THE_PAGE.has(status) || pipelineSummary(statusFor(status)) !== null;
      expect(claimed).toBe(true);
    });
  }

  it("never hands a launch video to the editor, at any status", () => {
    // A launch video has no timeline. Opening the editor on one showed "Timeline
    // not found", and its preview then queued a proxy of a recording that does
    // not exist — whose failure marked the finished video failed.
    for (const status of ALL_STATUSES) expect(handsOverToEditor(status, "launch"), status).toBe(false);
  });

  it("waits for the project before handing over", () => {
    // The status and the project arrive together; until the kind is known the
    // answer is "not yet", not "probably a demo".
    expect(handsOverToEditor("completed", null)).toBe(false);
    expect(handsOverToEditor("completed", "demo")).toBe(true);
  });

  it("shows progress for the states that are working, and only those", () => {
    // Not `rendering`: the nav bar reports that one on every screen, and the
    // editor is where somebody watching a render wants to be.
    expect(pipelineSummary(statusFor("processing"))).not.toBeNull();
    expect(pipelineSummary(statusFor("uploaded"))).not.toBeNull();
    expect(pipelineSummary(statusFor("ready"))).toBeNull();
    expect(pipelineSummary(statusFor("rendering"))).toBeNull();
  });

  it("names the step rather than saying 'Processing' when it knows one", () => {
    const summary = pipelineSummary({
      id: "p",
      status: "processing",
      step: "voice-generated",
      progress: 0.6,
      error: null,
      completedSteps: [],
    } as never);
    expect(summary?.text).toBe("Generating narration");
    expect(summary?.progress).toBe(0.6);
  });
});
