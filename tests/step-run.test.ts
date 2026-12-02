import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@veyso/database";
import { runStep, SNAPSHOT_RETENTION } from "../apps/worker/src/steps.js";
import type { Job } from "@veyso/database";

const databaseReachable = await Promise.race([
  prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
]);

let projectId = "";
let jobId = "";

beforeAll(async () => {
  if (!databaseReachable) return;
  const project = await prisma.project.create({ data: { name: "step-run test" } });
  projectId = project.id;
  const job = await prisma.job.create({ data: { projectId, type: "process" } });
  jobId = job.id;
});

afterAll(async () => {
  if (!databaseReachable) return;
  await prisma.project.deleteMany({ where: { id: projectId } });
  await prisma.$disconnect();
});

describe.skipIf(!databaseReachable)("StepRun", () => {
  it("stores a run with its summary and snapshot", async () => {
    const run = await prisma.stepRun.create({
      data: {
        projectId,
        jobId,
        attempt: 0,
        step: "transcribed",
        status: "completed",
        finishedAt: new Date(),
        durationMs: 31_400,
        summary: { segments: 42, provider: "mock" },
        snapshot: { segments: [{ index: 0, start: 0, end: 1, text: "hello" }] },
        snapshotBytes: 64,
      },
    });

    const read = await prisma.stepRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(read.step).toBe("transcribed");
    expect(read.status).toBe("completed");
    expect(read.durationMs).toBe(31_400);
    expect((read.summary as { segments: number }).segments).toBe(42);
  });

  it("allows a run with no snapshot, which is how a pruned row reads", async () => {
    const run = await prisma.stepRun.create({
      data: { projectId, jobId, step: "uploaded", status: "completed", summary: {} },
    });
    const read = await prisma.stepRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(read.snapshot).toBeNull();
    expect(read.snapshotBytes).toBeNull();
  });

  it("cascades away with its project", async () => {
    const doomed = await prisma.project.create({ data: { name: "doomed" } });
    const job = await prisma.job.create({ data: { projectId: doomed.id, type: "voice" } });
    await prisma.stepRun.create({
      data: { projectId: doomed.id, jobId: job.id, step: "voice-generated", status: "failed", error: "nope" },
    });

    await prisma.project.delete({ where: { id: doomed.id } });
    expect(await prisma.stepRun.count({ where: { projectId: doomed.id } })).toBe(0);
  });
});

const fakeJob = (): Job => ({ id: jobId, projectId, attemptCount: 0 }) as unknown as Job;

describe.skipIf(!databaseReachable)("runStep", () => {
  it("returns the step's value so pipelines can use it", async () => {
    const value = await runStep(fakeJob(), "uploaded", async () => ({
      value: { assetId: "abc" },
      summary: { bytes: 10 },
    }));
    expect(value.assetId).toBe("abc");
  });

  it("records a completed run with its duration and summary", async () => {
    await runStep(fakeJob(), "audio-extracted", async () => ({ value: null, summary: { bytes: 2048 } }));
    const run = await prisma.stepRun.findFirstOrThrow({
      where: { projectId, step: "audio-extracted" },
      orderBy: { startedAt: "desc" },
    });
    expect(run.status).toBe("completed");
    expect(run.durationMs).toBeGreaterThanOrEqual(0);
    expect((run.summary as { bytes: number }).bytes).toBe(2048);
  });

  it("records skipped when the step declined to run", async () => {
    // A silent recording reports audio-extracted and transcribed without doing
    // either. A 0ms `completed` row would assert work that never happened.
    await runStep(fakeJob(), "transcribed", async () => ({ value: null, skipped: true }));
    const run = await prisma.stepRun.findFirstOrThrow({
      where: { projectId, step: "transcribed" },
      orderBy: { startedAt: "desc" },
    });
    expect(run.status).toBe("skipped");
    expect(run.snapshot).toBeNull();
  });

  it("records the failure and rethrows the original error untouched", async () => {
    // runJob inspects the error to decide whether the job is retryable, so
    // wrapping or swallowing it here would silently change retry behaviour.
    const boom = new Error("provider exploded");
    await expect(
      runStep(fakeJob(), "script-generated", async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);

    const run = await prisma.stepRun.findFirstOrThrow({
      where: { projectId, step: "script-generated" },
      orderBy: { startedAt: "desc" },
    });
    expect(run.status).toBe("failed");
    expect(run.error).toBe("provider exploded");
  });

  it("stores a snapshot with its size", async () => {
    await runStep(fakeJob(), "timeline-built", async () => ({
      value: null,
      summary: { version: 1 },
      snapshot: { version: 1, durationSeconds: 60, tracks: { "body-voice": 3 } },
    }));
    const run = await prisma.stepRun.findFirstOrThrow({
      where: { projectId, step: "timeline-built" },
      orderBy: { startedAt: "desc" },
    });
    expect(run.snapshot).not.toBeNull();
    expect(run.snapshotBytes).toBeGreaterThan(0);
  });

  it("keeps only the most recent snapshots and never drops the summaries", async () => {
    const runs = SNAPSHOT_RETENTION + 3;
    for (let index = 0; index < runs; index += 1) {
      await runStep(fakeJob(), "prune-me", async () => ({
        value: null,
        summary: { index },
        snapshot: { index },
      }));
    }

    const all = await prisma.stepRun.findMany({ where: { projectId, step: "prune-me" } });
    expect(all).toHaveLength(runs);
    expect(all.filter((run) => run.snapshot !== null)).toHaveLength(SNAPSHOT_RETENTION);
    expect(all.filter((run) => run.snapshotBytes !== null)).toHaveLength(SNAPSHOT_RETENTION);
  });

  it("still runs the step and returns its value when the run cannot be recorded", async () => {
    // A project that produced a video but could not write its own history is
    // still a project with a video. An unknown jobId violates the foreign key,
    // so the opening insert genuinely fails rather than being mocked away.
    const orphan = { id: randomUUID(), projectId, attemptCount: 0 } as unknown as Job;
    let ran = false;

    const value = await runStep(orphan, "uploaded", async () => {
      ran = true;
      return { value: { ok: true }, summary: { bytes: 1 } };
    });

    expect(ran).toBe(true);
    expect(value.ok).toBe(true);
  });

  it("still resolves, and records the run, when the snapshot cannot be serialised", async () => {
    // Steps hand back provider-shaped objects, so a value JSON cannot express is
    // a live possibility. Recording is advisory: failing to store the history
    // must not turn a step that worked into a failed one, nor lose its value.
    const value = await runStep(fakeJob(), "cut-planned", async () => ({
      value: { ok: true },
      summary: { scenes: 3 },
      // A BigInt is the shape a provider-derived snapshot plausibly arrives in;
      // JSON.stringify throws on it.
      snapshot: { tokens: 12n },
    }));

    expect(value.ok).toBe(true);

    const run = await prisma.stepRun.findFirstOrThrow({
      where: { projectId, step: "cut-planned" },
      orderBy: { startedAt: "desc" },
    });
    expect(run.status).toBe("completed");
    expect(run.error).toBeNull();
    expect(run.snapshot).toBeNull();
    expect(run.snapshotBytes).toBeNull();
    expect((run.summary as { scenes: number }).scenes).toBe(3);
  });

  it("still resolves with the step's value when the closing update cannot be recorded", async () => {
    // Restored by hand rather than with mockRestore. The Prisma client is
    // proxy-backed, so mockRestore deletes the property instead of putting the
    // original back, and every later test in this file then fails with
    // "prisma.stepRun.update is not a function".
    const original = prisma.stepRun.update;
    const failOnce = vi.fn().mockRejectedValueOnce(new Error("connection reset"));
    (prisma.stepRun as { update: unknown }).update = failOnce;

    try {
      const value = await runStep(fakeJob(), "voice-generated", async () => ({
        value: { ok: true },
        summary: { bytes: 1 },
      }));
      expect(value.ok).toBe(true);
      expect(failOnce).toHaveBeenCalledTimes(1);
    } finally {
      (prisma.stepRun as { update: unknown }).update = original;
    }
  });
});

describe.skipIf(!databaseReachable)("runStep with a non-fatal failure", () => {
  it("records the step as failed while letting the pipeline carry on", async () => {
    // Some steps are deliberately never fatal: a failed visual description
    // costs the project its richest context, but failing the upload over it
    // would cost the project everything. Those steps used to be recorded as
    // `skipped` with no error, which made a sixteen-second failure look
    // identical to a no-op the pipeline never attempted.
    const value = await runStep(fakeJob(), "visuals-analysed", async () => ({
      value: { described: false },
      error: "Gemini request failed (404): model retired",
      summary: { model: null },
    }));

    expect(value.described).toBe(false);

    const run = await prisma.stepRun.findFirstOrThrow({
      where: { projectId, step: "visuals-analysed" },
      orderBy: { startedAt: "desc" },
    });
    expect(run.status).toBe("failed");
    expect(run.error).toContain("404");
    expect(run.durationMs).not.toBeNull();
  });

  it("prefers the failure over skipped when a step reports both", async () => {
    const run = await runStep(fakeJob(), "both-flags", async () => ({
      value: null,
      skipped: true,
      error: "it actually failed",
    })).then(() =>
      prisma.stepRun.findFirstOrThrow({ where: { projectId, step: "both-flags" }, orderBy: { startedAt: "desc" } }),
    );
    expect(run.status).toBe("failed");
  });
});
