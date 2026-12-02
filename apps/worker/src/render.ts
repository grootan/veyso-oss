import { downloadFilename, NotFoundError, type PipelineStep, validateTimeline } from "@veyso/core";
import { prisma, type Job } from "@veyso/database";
import { createStorage } from "@veyso/media";
import { getBundle, makeCancelSignal, renderTimeline, startAssetServer } from "@veyso/renderer";
import { runStep } from "./steps.js";
import { Cancelled, isCancellation } from "./cancelled.js";

/**
 * Renders an approved timeline to a file and records the result.
 *
 * Rendering happens here and never inside an API request: it is minutes of CPU
 * plus a headless browser, and it has to survive the user closing the tab. The
 * encoding itself lives in `@veyso/renderer` so the CLI runs the exact same
 * path.
 */
export async function runRenderPipeline(
  job: Job,
  report: (step: PipelineStep | string, progress: number) => Promise<boolean>,
): Promise<void> {
  const renderJob = await prisma.renderJob.findUnique({ where: { jobId: job.id } });
  if (!renderJob) throw new NotFoundError("Render job");

  const timeline = validateTimeline(renderJob.timelineSnapshot);
  const storage = createStorage();

  // The name, read before the render rather than after it, for the output's filename.
  const project = await prisma.project.update({
    where: { id: job.projectId },
    data: { status: "rendering" },
    select: { name: true },
  });
  await report("bundling", 0.02);

  // The headless browser fetches media over HTTP, so the storage root is served
  // on loopback for the duration of the render.
  const assets = await startAssetServer(storage);
  const output = await storage.reserve(`render-${renderJob.id}.${renderJob.format}`, "renders");

  try {
    // `getBundle` memoises per process, so `renderTimeline` below reuses exactly
    // this bundle rather than building a second one — calling it here is what
    // lets the step measure webpack's cost instead of burying it inside the
    // render, where it reads as slow encoding. The recorded duration is
    // therefore minutes on a worker's first render and near zero on every one
    // after, which is the truth about where the time went.
    //
    // Inside the try, so a bundle failure still marks the project failed and
    // still closes the asset server, exactly as it did when it threw from
    // `renderTimeline`.
    await runStep(job, "bundled", async () => ({
      value: await getBundle(),
      summary: { format: renderJob.format },
    }));

    await report("rendering", 0.05);

    await runStep(job, "rendered", async () => {
      // Remotion tears its browser down and rejects when this fires, rather
      // than running to the end and discarding the result — which for a render
      // measured in hours is the whole difference between cancelling a render
      // and waiting for one.
      const { cancelSignal, cancel } = makeCancelSignal();

      const { durationSeconds } = await renderTimeline({
        timeline,
        cancelSignal,
        outputPath: output.path,
        assetBaseUrl: assets.baseUrl,
        width: renderJob.width,
        height: renderJob.height,
        fps: renderJob.fps,
        crf: renderJob.crf,
        codec: renderJob.codec === "h265" ? "h265" : "h264",
        // Fire and forget: a progress write must never block the encoder. The
        // same write answers whether the job is still wanted, so a cancellation
        // is noticed on the next frame at no extra cost.
        onProgress: (progress) =>
          void report("rendering", 0.05 + progress * 0.92).then((wanted) => {
            if (!wanted) cancel();
          }),
      });

      // Publishes the render. On object storage this is the upload, so it has
      // to happen before any row names the key — a finished render nobody can
      // fetch is worse than a failed one.
      const info = await output.commit();

      const asset = await prisma.videoAsset.create({
        data: {
          projectId: job.projectId,
          key: output.key,
          // The project's name, not the render's id. The key stays unique —
          // `output.key` is still render-<uuid> — because a bucket needs
          // uniqueness and a downloads folder needs a name.
          filename: downloadFilename(project.name, renderJob.format),
          mimeType: renderJob.format === "webm" ? "video/webm" : "video/mp4",
          sizeBytes: BigInt(info.sizeBytes),
          durationSeconds,
          width: renderJob.width,
          height: renderJob.height,
          fps: renderJob.fps,
          kind: "render",
        },
      });

      await prisma.renderOutput.upsert({
        where: { renderJobId: renderJob.id },
        create: {
          renderJobId: renderJob.id,
          assetId: asset.id,
          key: output.key,
          sizeBytes: BigInt(info.sizeBytes),
          durationSeconds,
        },
        update: { assetId: asset.id, key: output.key, sizeBytes: BigInt(info.sizeBytes), durationSeconds },
      });

      return {
        value: asset,
        // No snapshot: `RenderJob.timelineSnapshot` already holds the timeline
        // this render was made from, and copying it would double the largest
        // payload in the schema to say what is already stored.
        summary: {
          width: renderJob.width,
          height: renderJob.height,
          fps: renderJob.fps,
          codec: renderJob.codec,
          crf: renderJob.crf,
          durationSeconds,
          bytes: info.sizeBytes,
        },
      };
    });

    await pruneOldExports(job.projectId, storage);
    await prisma.project.update({ where: { id: job.projectId }, data: { status: "completed" } });
    await report("rendering", 1);
  } catch (error) {
    // A cancelled render is not a failed one. The project goes back to `ready`
    // — it still has the timeline it had a moment ago, and marking it failed
    // would say something went wrong with work somebody deliberately stopped.
    // The entrypoint recognises this and leaves the job row alone, because the
    // row is already `cancelled`; that is how the render found out.
    if (isCancellation(error)) {
      await prisma.project.update({ where: { id: job.projectId }, data: { status: "ready" } }).catch(() => undefined);
      throw new Cancelled();
    }

    await prisma.project.update({ where: { id: job.projectId }, data: { status: "failed" } });
    throw error;
  } finally {
    await assets.close();
  }
}

/** How many finished exports a project keeps. */
const EXPORTS_KEPT = 5;

/**
 * Deletes all but the newest few exports.
 *
 * Renders are the largest thing the application writes — tens of megabytes each
 * — and a project re-rendered a dozen times while tuning a zoom would otherwise
 * keep every attempt for ever. Five is enough to go back to the one that was
 * right without turning the disk into an archive.
 *
 * The file goes first and the row second: a row pointing at a missing file is a
 * broken download, whereas a file with no row is merely wasted space that the
 * next prune cannot see. Neither is good, but only one of them lies to the user.
 */
async function pruneOldExports(projectId: string, storage: ReturnType<typeof createStorage>): Promise<void> {
  try {
    const outputs = await prisma.renderOutput.findMany({
      where: { renderJob: { projectId } },
      orderBy: { createdAt: "desc" },
      include: { asset: true },
    });

    for (const output of outputs.slice(EXPORTS_KEPT)) {
      await storage.delete(output.key).catch(() => undefined);
      await prisma.renderOutput.delete({ where: { id: output.id } });
      if (output.assetId) await prisma.videoAsset.delete({ where: { id: output.assetId } }).catch(() => undefined);
    }

    const removed = Math.max(0, outputs.length - EXPORTS_KEPT);
    if (removed > 0) console.info(`[render] pruned ${removed} old export${removed === 1 ? "" : "s"}`);
  } catch (error) {
    // Housekeeping must never fail a render that already succeeded.
    console.warn(`[render] could not prune old exports: ${(error as Error).message}`);
  }
}
