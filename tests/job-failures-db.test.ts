import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AppError, ProviderError } from "@veyso/core";
import {
  JOB_FAILURE_MAX_TEXT,
  failureDetails,
  failureStack,
  prisma,
  recordJobFailure,
  sweepOldJobFailures,
} from "@veyso/database";

const reachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);
const suite = reachable ? describe : describe.skip;

describe("what a failure keeps", () => {
  it("keeps the stack with every cause after it", () => {
    const root = new Error("socket hang up");
    const wrapped = new Error("Anthropic request failed", { cause: root });
    const stack = failureStack(wrapped)!;
    expect(stack).toContain("Anthropic request failed");
    expect(stack).toContain("Caused by: Error: socket hang up");
    expect(failureStack("a string")).toBeNull();
  });

  it("caps a stack at 8 KB", () => {
    const error = new Error("x");
    error.stack = "y".repeat(20_000);
    expect(failureStack(error)!.length).toBe(JOB_FAILURE_MAX_TEXT);
  });

  it("keeps details that are too big, circular or bigints as something a column can hold", () => {
    expect(failureDetails(undefined)).toBeNull();
    expect(failureDetails({ status: 500 })).toEqual({ status: 500 });
    expect(failureDetails({ size: 10n })).toEqual({ size: "10" });
    const big = failureDetails({ text: "z".repeat(20_000) }) as { truncated: boolean; text: string };
    expect(big.truncated).toBe(true);
    expect(big.text.length).toBe(JOB_FAILURE_MAX_TEXT);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(failureDetails(circular)).toHaveProperty("unserialisable");
  });
});

const projectIds: string[] = [];
async function failedJob() {
  const project = await prisma.project.create({ data: { name: "Failing film" } });
  projectIds.push(project.id);
  return prisma.job.create({ data: { projectId: project.id, type: "process", status: "failed" } });
}

afterAll(async () => {
  if (reachable) await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
});

suite("recording a job's failed tries", () => {
  it("writes each try with its message, code, step, stack and details", async () => {
    const job = await failedJob();
    await recordJobFailure({
      jobId: job.id,
      attempt: 1,
      step: "transcribe",
      retryable: true,
      error: new ProviderError("Anthropic rate limit reached", true, { status: 429 }),
    });
    await recordJobFailure({ jobId: job.id, attempt: 2, step: null, retryable: false, error: "plain text" });

    const rows = await prisma.jobFailure.findMany({ where: { jobId: job.id }, orderBy: { attempt: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      attempt: 1,
      step: "transcribe",
      code: "provider_error",
      retryable: true,
      message: "Anthropic rate limit reached",
      details: { status: 429 },
    });
    expect(rows[0]!.stack).toContain("ProviderError");
    expect(rows[1]).toMatchObject({ attempt: 2, code: null, message: "plain text", stack: null, details: null });
  });

  it("keeps an AppError's own code", async () => {
    const job = await failedJob();
    await recordJobFailure({
      jobId: job.id,
      attempt: 1,
      step: null,
      retryable: false,
      error: new AppError("nope", 400, "bad_upload"),
    });
    expect((await prisma.jobFailure.findFirst({ where: { jobId: job.id } }))!.code).toBe("bad_upload");
  });

  it("never throws, even for a job that is gone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      recordJobFailure({ jobId: randomUUID(), attempt: 1, step: null, retryable: false, error: new Error("x") }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("goes with its job, and after 90 days", async () => {
    const job = await failedJob();
    const old = await prisma.jobFailure.create({
      data: {
        jobId: job.id,
        attempt: 1,
        message: "old",
        retryable: false,
        createdAt: new Date(Date.now() - 91 * 86400_000),
      },
    });
    const recent = await prisma.jobFailure.create({
      data: { jobId: job.id, attempt: 2, message: "recent", retryable: false },
    });
    expect(await sweepOldJobFailures()).toBeGreaterThanOrEqual(1);
    expect(await prisma.jobFailure.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.jobFailure.findUnique({ where: { id: recent.id } })).not.toBeNull();

    await prisma.job.delete({ where: { id: job.id } });
    expect(await prisma.jobFailure.findUnique({ where: { id: recent.id } })).toBeNull();
  });
});
