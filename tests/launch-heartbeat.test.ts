import { afterEach, describe, expect, it, vi } from "vitest";
import { HEARTBEAT_MAX_MS, withHeartbeat } from "../apps/worker/src/heartbeat.js";

/**
 * A live launch film must not look abandoned.
 *
 * The API settles a version as failed when its job has been quiet for fifteen
 * minutes, and writing a page can be quiet that long. The heartbeat repeats
 * the last progress every minute, and stops however the work ends.
 */
describe("the launch job's heartbeat", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("repeats the last step and progress every interval, and stops when the work ends", async () => {
    vi.useFakeTimers();
    const report = vi.fn(async () => true);
    let finish: (value: string) => void = () => undefined;
    const running = withHeartbeat(report, 60_000, async (tracked) => {
      await tracked("rendering", 0.5);
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith("rendering", 0.5);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(report).toHaveBeenCalledTimes(4);

    finish("done");
    await expect(running).resolves.toBe("done");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(report).toHaveBeenCalledTimes(4);
  });

  it("stops when the work throws", async () => {
    vi.useFakeTimers();
    const report = vi.fn(async () => true);
    await expect(
      withHeartbeat(report, 60_000, async () => {
        throw new Error("render failed");
      }),
    ).rejects.toThrow("render failed");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(report).not.toHaveBeenCalled();
  });

  it("survives a report that answers 'cancelled' or throws", async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const answers = [false, "throw"];
      const report = vi.fn(async () => {
        const answer = answers.shift();
        if (answer === "throw") throw new Error("database gone");
        return false;
      });
      let finish: () => void = () => undefined;
      const running = withHeartbeat(
        report,
        60_000,
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      await vi.advanceTimersByTimeAsync(120_000);
      expect(report).toHaveBeenCalledTimes(2);
      finish();
      await running;
      await vi.advanceTimersByTimeAsync(0);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("stops beating after its cap, so a wedged job can be settled", async () => {
    vi.useFakeTimers();
    expect(HEARTBEAT_MAX_MS).toBe(45 * 60_000);
    const report = vi.fn(async () => true);
    let finish: () => void = () => undefined;
    const running = withHeartbeat(
      report,
      60_000,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MAX_MS);
    // One beat a minute up to the cap; the beat due at the cap itself may or
    // may not land, but none after it.
    const atCap = report.mock.calls.length;
    expect(atCap).toBeGreaterThanOrEqual(44);
    expect(atCap).toBeLessThanOrEqual(45);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(report).toHaveBeenCalledTimes(atCap);
    finish();
    await running;
  });
});
