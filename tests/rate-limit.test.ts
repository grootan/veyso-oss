import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRateLimit } from "../apps/api/src/rate-limit.js";

describe("the in-memory rate limit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-14T09:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts each key on its own", () => {
    const limited = createRateLimit({ windowMs: 60_000, perWindow: 2 });
    expect([limited("a"), limited("a"), limited("a")]).toEqual([false, false, true]);
    expect(limited("b")).toBe(false);
  });

  it("starts again once the window has passed", () => {
    const limited = createRateLimit({ windowMs: 60_000, perWindow: 1 });
    expect(limited("a")).toBe(false);
    expect(limited("a")).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(limited("a")).toBe(false);
  });

  it("refuses a new key when full, and lets it in after the old ones expire", () => {
    const limited = createRateLimit({ windowMs: 60_000, perWindow: 5, maxKeys: 3 });
    for (const key of ["a", "b", "c"]) expect(limited(key)).toBe(false);
    expect(limited("d")).toBe(true);
    // A key it already holds is still counted, not refused for the map being full.
    expect(limited("a")).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(limited("d")).toBe(false);
    expect(limited("e")).toBe(false);
  });

  it("sweeps at most once a window, so an expired key can hold its place until the next sweep", () => {
    const limited = createRateLimit({ windowMs: 60_000, perWindow: 1, maxKeys: 2 });
    expect(limited("a")).toBe(false); // swept at 0s; next sweep at 60s
    vi.advanceTimersByTime(10_000);
    expect(limited("b")).toBe(false); // expires at 70s
    vi.advanceTimersByTime(50_000);
    expect(limited("c")).toBe(false); // the 60s sweep drops "a"; next sweep at 120s
    vi.advanceTimersByTime(20_000);
    expect(limited("d")).toBe(true); // "b" has expired but is not swept until 120s
    expect(limited("b")).toBe(false); // its own window starts again
    vi.advanceTimersByTime(40_000);
    expect(limited("d")).toBe(false);
  });
});
