import { describe, expect, it } from "vitest";
import { carryFocusEffects, planFocusEffects } from "@veyso/timeline";
import type { Action, FocusEffect } from "@veyso/core";

/**
 * Focus effects used to be recomputed from the detected actions on every
 * rebuild, which meant an edit lasted until the next one and a deletion undid
 * itself. They are authored now: once a timeline exists, its effects are the
 * truth and a rebuild carries them.
 */
const action = (id: string, timestamp: number): Action => ({
  id,
  timestamp,
  type: "click",
  source: "vision",
  target: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 },
});

const effect = (over: Partial<FocusEffect> = {}): FocusEffect => ({
  id: "focus-a1",
  actionId: "a1",
  mode: "zoom",
  start: 10,
  duration: 2,
  target: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 },
  zoom: 1.35,
  easing: "ease-in-out",
  click: false,
  ...over,
});

describe("carryFocusEffects", () => {
  it("keeps an effect the user moved rather than snapping it back to its action", () => {
    const carried = carryFocusEffects([effect({ start: 42 })], 120);

    expect(carried).toHaveLength(1);
    expect(carried[0].start).toBe(42);
  });

  it("keeps an effect that belongs to no action at all", () => {
    // Added from the timeline rather than promoted from a detected click. The
    // old reconcile dropped these outright.
    const carried = carryFocusEffects([effect({ id: "focus-manual", actionId: undefined })], 120);

    expect(carried).toHaveLength(1);
    expect(carried[0].id).toBe("focus-manual");
  });

  it("does not resurrect an effect that was deleted", () => {
    expect(carryFocusEffects([], 120)).toEqual([]);
  });

  it("drops an effect that now starts past the end of the recording", () => {
    // Auto-cut shortened the body underneath it.
    expect(carryFocusEffects([effect({ start: 200 })], 120)).toEqual([]);
  });

  it("shortens an effect that would run past the end", () => {
    const carried = carryFocusEffects([effect({ start: 119, duration: 5 })], 120);

    expect(carried).toHaveLength(1);
    expect(carried[0].start + carried[0].duration).toBeCloseTo(120, 3);
  });

  it("drops an effect with no room left rather than emitting a flash frame", () => {
    expect(carryFocusEffects([effect({ start: 119.95, duration: 5 })], 120)).toEqual([]);
  });

  it("keeps them in start order however they were edited", () => {
    const carried = carryFocusEffects([effect({ id: "b", start: 40 }), effect({ id: "a", start: 10 })], 120);

    expect(carried.map((entry) => entry.id)).toEqual(["a", "b"]);
  });
});

describe("planFocusEffects still seeds a brand new timeline", () => {
  it("produces one effect per targeted action", () => {
    const seeded = planFocusEffects([action("a1", 10), action("a2", 40)], 120);

    expect(seeded).toHaveLength(2);
    expect(seeded[0].actionId).toBe("a1");
  });
});
