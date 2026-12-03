import { createServer, type Server } from "node:http";
import { AppError, ProviderError, limits, type PipelineStep } from "@veyso/core";
import { jobQueue, prisma, recordJobFailure, type Job } from "@veyso/database";
import { shutdownAiObservability, withAiObservabilityContext } from "@veyso/providers";
import {
  runAutoCutPipeline,
  runProcessPipeline,
  runProxyPipeline,
  runVisionPipeline,
  runScriptPipeline,
  runVoicePipeline,
  runThumbnailPipeline,
} from "./pipeline.js";
import { runRenderPipeline } from "./render.js";
import { runLaunchPipeline } from "./launch.js";
import { runLanguageVoiceJob, runTranslateJob } from "./languages.js";
import { failedForGood, settleFailure } from "./failure.js";
import { Cancelled } from "./cancelled.js";
import { readCutSourceSetting } from "./cut-source.js";
import { failVersion } from "./versions.js";
import { SWEEP_EVERY_MS, sweepDeadJobs } from "./dead-jobs.js";
import { maybeSweepJobFailures } from "./job-failure-sweep.js";
import { idleExitMsFrom } from "./idle.js";
import { createPoller } from "./poll.js";

const POLL_INTERVAL_MS = Number(process.env.WORKER_POLL_MS ?? 1500);
/** How long a worker with nothing to do waits before stopping itself; 0 is never. */
const IDLE_EXIT_MS = idleExitMsFrom(process.env);

let shuttingDown = false;
/** When the poll loop last ran. A worker that has stopped polling is not alive. */
let lastTickAt = Date.now();
/** Set by `main`: how the poll loop asks for the same graceful stop a SIGTERM gets. */
let requestShutdown: ((reason: string) => void) | null = null;

/**
 * Decides whether a failure is worth another attempt. Provider timeouts and
 * 5xx responses are transient; a bad upload or an invalid timeline will fail the
 * same way forever, and retrying it only delays the error the user needs.
 */
function isRetryable(error: unknown): boolean {
  if (error instanceof ProviderError) return error.retryable;
  if (error instanceof AppError) return error.statusCode >= 500;
  const message = error instanceof Error ? error.message : "";
  return /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(message);
}

async function runJob(job: Job): Promise<void> {
  // The progress write answers whether the job is still wanted, so a render
  // learns it has been cancelled on its next frame without a second query.
  // The step it was on, for the failure record: the row's own copy is a query away.
  let lastStep: string | null = job.step;
  const report = async (step: PipelineStep | string, progress: number): Promise<boolean> => {
    lastStep = step;
    try {
      return await jobQueue.progress(job.id, step, progress);
    } catch {
      // Progress is advisory; losing an update must not abort the job, and
      // must not be mistaken for a cancellation either.
      return true;
    }
  };

  console.info(`[worker] ${job.type} job ${job.id} (attempt ${job.attemptCount})`);

  try {
    await withAiObservabilityContext({ sessionId: `project-${job.projectId}`, traceId: job.id }, async () => {
      let note: string | null = null;
      if (job.type === "process") note = await runProcessPipeline(job, report);
      else if (job.type === "script") note = await runScriptPipeline(job, report);
      else if (job.type === "voice") note = await runVoicePipeline(job, report);
      else if (job.type === "autocut") note = await runAutoCutPipeline(job, report);
      else if (job.type === "proxy") note = await runProxyPipeline(job, report);
      else if (job.type === "vision") note = await runVisionPipeline(job, report);
      else if (job.type === "thumbnail") note = await runThumbnailPipeline(job, report);
      else if (job.type === "launch") note = await runLaunchPipeline(job, report);
      else if (job.type === "translate") note = await runTranslateJob(job, report);
      else if (job.type === "language_voice") note = await runLanguageVoiceJob(job, report);
      else await runRenderPipeline(job, report);

      await jobQueue.complete(job.id, note);
      console.info(`[worker] ${job.type} job ${job.id} completed`);
    });
  } catch (error) {
    // Cancelling is not failing. The row is already `cancelled` — it is what
    // the job noticed — so there is nothing to record and nothing to retry.
    if (error instanceof Cancelled) {
      console.info(`[worker] ${job.type} job ${job.id} cancelled`);
      // A cancelled launch version is over just as a failed one is, and one
      // left `making` would block every version after it.
      const settled =
        job.type === "launch"
          ? failVersion(job.id, job.projectId)
          : prisma.project.update({ where: { id: job.projectId }, data: { status: "ready" } });
      await settled.catch(() => undefined);
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    const retryable = isRetryable(error);
    console.error(`[worker] ${job.type} job ${job.id} failed${retryable ? " (will retry)" : ""}: ${message}`);

    // The code, not only the message, so the project screen can tell failures
    // apart without matching on wording.
    await jobQueue.fail(job.id, message, retryable, error instanceof AppError ? error.code : null);
    // Every try, with its stack and details, for debugging. Never throws.
    await recordJobFailure({ jobId: job.id, attempt: job.attemptCount, step: lastStep, error, retryable });

    // A failure that will be retried settles nothing yet.
    if (!failedForGood(job, retryable)) return;

    await settleFailure(job);
  }
}

/** When this worker last looked for dead jobs, and whether it is looking now. */
let lastSweepAt = 0;
let sweeping = false;

/**
 * Looks for jobs whose worker died, once a minute, alongside the polling
 * rather than in its way: it is a query or two, and a worker busy with
 * renders is exactly the one whose neighbour may have crashed.
 */
function maybeSweep(): void {
  if (sweeping || shuttingDown || Date.now() - lastSweepAt < SWEEP_EVERY_MS) return;
  sweeping = true;
  lastSweepAt = Date.now();
  void sweepDeadJobs()
    .catch((error) => console.error("[worker] dead-job sweep failed", error))
    .finally(() => {
      sweeping = false;
    });
}

/** Claims jobs, stopping itself when idle (see poll.ts). */
const poller = createPoller({
  concurrency: () => limits.workerConcurrency,
  claimJob: () => jobQueue.claim(),
  runJob,
  sweeping: () => sweeping,
  idleExitMs: IDLE_EXIT_MS,
  now: () => Date.now(),
  onIdle: () => {
    console.info(`[worker] idle for ${Math.round(IDLE_EXIT_MS / 60_000)}m, stopping`);
    requestShutdown?.("idle");
  },
});

async function tick(): Promise<void> {
  maybeSweep();
  void maybeSweepJobFailures();
  await poller.tick();
}

/**
 * A liveness endpoint, so the platform can tell a running worker from a hung one.
 *
 * The worker has no HTTP surface of its own — it takes work from the database,
 * not from requests. But a process that is alive and a process that is still
 * polling are different things, and only the second one is doing its job. This
 * answers 200 while the loop is ticking and 503 once it has stopped, which is
 * what a health check needs in order to mean anything. It binds to loopback
 * unless WORKER_HEALTH_HOST says otherwise; nothing outside the deployment
 * should ever reach it.
 */
function startLiveness(): Server | null {
  const port = Number(process.env.WORKER_HEALTH_PORT ?? 0);
  if (!port) return null;

  const server = createServer((request, response) => {
    // A poll interval is 1.5s by default; three missed ones is a stuck loop,
    // not a slow one.
    const stalled = Date.now() - lastTickAt > Math.max(15_000, POLL_INTERVAL_MS * 3);
    const healthy = !shuttingDown && !stalled;
    const body = JSON.stringify({
      status: healthy ? "ok" : "stalled",
      inFlight: poller.inFlight(),
      concurrency: limits.workerConcurrency,
      lastTickAt: new Date(lastTickAt).toISOString(),
    });
    response
      .writeHead(healthy ? 200 : 503, { "content-type": "application/json" })
      .end(request.method === "HEAD" ? undefined : body);
  });
  server.listen(port, process.env.WORKER_HEALTH_HOST || "127.0.0.1", () => {
    console.info(`[worker] liveness on :${port}`);
  });
  return server;
}

async function main(): Promise<void> {
  // A misspelt switch fails here, at deploy, rather than quietly cutting the old way.
  console.info(`[worker] cuts from ${readCutSourceSetting()}`);
  console.info(`[worker] ready (concurrency ${limits.workerConcurrency})`);
  console.info(
    IDLE_EXIT_MS > 0
      ? `[worker] stops itself after ${Math.round(IDLE_EXIT_MS / 60_000)}m idle`
      : "[worker] idle stop off",
  );
  const liveness = startLiveness();

  // Health signal for the container: the file's mtime tracks the last poll.
  const loop = setInterval(() => {
    lastTickAt = Date.now();
    void tick().catch((error) => console.error("[worker] poll failed", error));
  }, POLL_INTERVAL_MS);

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    poller.stop();
    console.info(`[worker] ${signal} received, finishing in-flight work`);
    clearInterval(loop);
    liveness?.close();

    // Give the current job a chance to land rather than orphaning it; anything
    // still running when the grace period expires is reclaimed by another
    // worker once its lock goes stale.
    const deadline = Date.now() + Number(process.env.WORKER_SHUTDOWN_MS ?? 30_000);
    while (poller.inFlight() > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    await shutdownAiObservability();
    await prisma.$disconnect();
    process.exit(0);
  };

  // An idle stop is the same graceful stop, ending in exit 0, which the
  // on-failure restart policy leaves stopped.
  requestShutdown = (reason) => void shutdown(reason);
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

void main();
