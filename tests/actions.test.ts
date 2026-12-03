import { describe, expect, it } from "vitest";
import { actionSchema, actionsIngestSchema, limits } from "@veyso/core";
import { buildTimeline, planFocusEffects } from "@veyso/timeline";
import { ingestActionMetadata } from "@veyso/providers";

/**
 * Interaction metadata is the one input that knows *what* was clicked rather
 * than merely that something changed, so it is worth pinning down: the recorder
 * is an untrusted client like any other, and the rest of the pipeline is
 * required to prefer what it reports over anything inferred.
 */

/** The shape the browser extension posts to /api/projects/:id/actions. */
const recorded = {
  actions: [
    {
      id: "a1",
      timestamp: 12.43,
      type: "click" as const,
      source: "metadata" as const,
      target: { x: 0.62, y: 0.18, width: 0.16, height: 0.07 },
      label: "Create Project",
      confidence: 1,
    },
    {
      id: "a2",
      timestamp: 19.2,
      type: "typing" as const,
      source: "metadata" as const,
      target: { x: 0.3, y: 0.44, width: 0.28, height: 0.06 },
      label: "Project name",
      confidence: 1,
    },
  ],
};

describe("recorder payloads", () => {
  it("accepts what the extension sends", () => {
    const parsed = actionsIngestSchema.safeParse(recorded);
    expect(parsed.success).toBe(true);
  });

  it("rejects a rectangle that overflows the frame", () => {
    // A control scrolled half off-screen must be clamped by the recorder, not
    // stored as-is — the renderer would otherwise zoom outside the picture.
    const parsed = actionSchema.safeParse({
      ...recorded.actions[0],
      target: { x: 0.9, y: 0.1, width: 0.4, height: 0.1 },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a timestamp beyond the recording limit", () => {
    const parsed = actionSchema.safeParse({
      ...recorded.actions[0],
      timestamp: limits.maxVideoDurationSeconds + 1,
    });
    expect(parsed.success).toBe(false);
  });

  it("caps how many actions one recording can contribute", () => {
    const flood = Array.from({ length: limits.maxActions + 1 }, (_, index) => ({
      ...recorded.actions[0],
      id: `a${index}`,
      timestamp: index * 0.01,
    }));
    expect(actionsIngestSchema.safeParse({ actions: flood }).success).toBe(false);
  });
});

describe("metadata ingest", () => {
  it("marks everything as metadata, whatever the client claimed", () => {
    const ingested = ingestActionMetadata([{ ...recorded.actions[0], source: "vision" }]);
    expect(ingested[0].source).toBe("metadata");
  });

  it("orders actions by time and drops malformed entries", () => {
    const ingested = ingestActionMetadata([{ ...recorded.actions[1] }, { ...recorded.actions[0] }, { nonsense: true }]);
    expect(ingested.map((action) => action.timestamp)).toEqual([12.43, 19.2]);
  });
});

describe("recorded actions drive the focus effects", () => {
  it("produces a focus effect per recorded click, using its label", () => {
    const { timeline } = buildTimeline({
      body: { assetKey: "source/a.mp4", duration: 30 },
      actions: recorded.actions,
    });

    const focus = timeline.sections.body.focus;
    expect(focus).toHaveLength(2);
    expect(focus[0].label).toBe("Create Project");
    // The click lands after a lead-in, so the cursor has time to travel there.
    expect(focus[0].start).toBeLessThan(12.43);
    expect(focus[0].click).toBe(true);
    expect(focus[1].click).toBe(false);
  });

  it("targets the rectangle the recorder reported, not a guess", () => {
    const effects = planFocusEffects(recorded.actions, 30);
    expect(effects[0].target).toEqual(recorded.actions[0].target);
  });

  it("still produces nothing for an action with no target", () => {
    // This is the difference between the two modes: video analysis knows when,
    // never where, so it cannot place a box.
    const effects = planFocusEffects([{ id: "v1", timestamp: 5, type: "unknown", source: "vision" }], 30);
    expect(effects).toHaveLength(0);
  });
});
