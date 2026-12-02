import { beforeEach, describe, expect, it, vi } from "vitest";

const failDeadJobs = vi.fn();
vi.mock("@veyso/database", () => ({
  failDeadJobs: (...args: unknown[]) => failDeadJobs(...args),
}));

const calls: string[] = [];
vi.mock("../apps/worker/src/failure.js", () => ({
  settleFailure: async (job: { id: string }) => void calls.push(`settle ${job.id}`),
}));

const { sweepDeadJobs } = await import("../apps/worker/src/dead-jobs.js");

const job = (id: string, type = "process") => ({ id, type, projectId: "p1", payload: {} });

describe("sweeping dead jobs", () => {
  beforeEach(() => {
    calls.length = 0;
    failDeadJobs.mockResolvedValue([]);
  });

  it("settles each dead job as a failure", async () => {
    failDeadJobs.mockResolvedValue([job("dead-1"), job("dead-2", "launch")]);
    expect(await sweepDeadJobs()).toBe(2);
    expect(calls).toEqual(["settle dead-1", "settle dead-2"]);
  });

  it("does nothing when no job is dead", async () => {
    expect(await sweepDeadJobs()).toBe(0);
    expect(calls).toEqual([]);
  });
});
