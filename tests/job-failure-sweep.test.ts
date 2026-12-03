import { afterEach, describe, expect, it, vi } from "vitest";
import {
  JOB_FAILURE_SWEEP_EVERY_MS,
  forgetJobFailureSweep,
  maybeSweepJobFailures,
} from "../apps/worker/src/job-failure-sweep.js";

afterEach(() => forgetJobFailureSweep());

describe("the daily job failure sweep", () => {
  it("runs once a day, not every tick", async () => {
    const sweep = vi.fn(async () => 3);
    const now = Date.now();
    expect(await maybeSweepJobFailures(now, sweep)).toBe(true);
    expect(await maybeSweepJobFailures(now + 60_000, sweep)).toBe(false);
    expect(await maybeSweepJobFailures(now + JOB_FAILURE_SWEEP_EVERY_MS + 1, sweep)).toBe(true);
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it("survives a failed sweep and tries again the next day", async () => {
    const sweep = vi.fn(async () => {
      throw new Error("db down");
    });
    const now = Date.now();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await maybeSweepJobFailures(now, sweep)).toBe(true);
      expect(await maybeSweepJobFailures(now + JOB_FAILURE_SWEEP_EVERY_MS + 1, sweep)).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});
