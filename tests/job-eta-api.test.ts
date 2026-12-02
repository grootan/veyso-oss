import { describe, expect, it, vi } from "vitest";

const typicalDurations = vi.fn();
vi.mock("@veyso/database", () => ({ prisma: {}, typicalDurations: (...a: unknown[]) => typicalDurations(...a) }));
const { etaOf, forgetTypical, typicalNow } = await import("../apps/api/src/eta.js");
import { EMPTY_TYPICAL } from "@veyso/core";

const job = (over = {}) => ({
  type: "launch",
  status: "processing",
  progress: 0.05,
  startedAt: new Date(0),
  updatedAt: new Date(60_000),
  lockedAt: new Date(60_000),
  ...over,
});

describe("time left for one job", () => {
  it("is unknown once a job has ended", () => {
    expect(etaOf(job({ status: "completed" }), EMPTY_TYPICAL, null, 60_000)).toEqual({ kind: "unknown" });
  });

  it("measures stalls from the last progress report", () => {
    const quiet = job({ progress: 0.5, lockedAt: new Date(0), updatedAt: new Date(0) });
    expect(etaOf(quiet, EMPTY_TYPICAL, null, 300_000)).toEqual({ kind: "slow" });
  });

  it("counts the voicing still to come while a language is being translated", () => {
    const translating = job({ type: "translate", payload: { languageId: "l1" } });
    expect(etaOf(translating, EMPTY_TYPICAL, null, 10_000)).toEqual({ kind: "typical", seconds: 180 });
  });

  it("does not, when the script stops for a check", () => {
    const translating = job({ type: "translate", payload: { languageId: "l1", review: true } });
    expect(etaOf(translating, EMPTY_TYPICAL, null, 10_000)).toEqual({ kind: "typical", seconds: 60 });
  });
});

describe("the typical durations cache", () => {
  it("asks the database once in ten minutes", async () => {
    forgetTypical();
    typicalDurations.mockReset().mockResolvedValue({ seconds: { launch: 300 }, perVideoSecond: {} });
    await typicalNow(0);
    await typicalNow(9 * 60_000);
    expect(typicalDurations).toHaveBeenCalledTimes(1);
    await typicalNow(11 * 60_000);
    expect(typicalDurations).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good answer when the database fails", async () => {
    forgetTypical();
    typicalDurations.mockReset().mockResolvedValueOnce({ seconds: { launch: 300 }, perVideoSecond: {} });
    await typicalNow(0);
    typicalDurations.mockRejectedValueOnce(new Error("gone"));
    expect((await typicalNow(11 * 60_000)).seconds.launch).toBe(300);
  });

  it("runs one read for every poll that lands as it expires", async () => {
    forgetTypical();
    typicalDurations.mockReset().mockResolvedValue({ seconds: { launch: 300 }, perVideoSecond: {} });
    await Promise.all([typicalNow(0), typicalNow(0), typicalNow(0)]);
    expect(typicalDurations).toHaveBeenCalledTimes(1);
  });
});
