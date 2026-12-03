import { jobQueue, prisma } from "@veyso/database";
import { buildServer } from "./server.js";
import { workerWakerFromEnv } from "./worker-wake.js";

const port = Number(process.env.PORT ?? 3000);
// Loopback unless told otherwise: there is no login, so an install run natively
// must not be reachable from the LAN. The Docker image sets 0.0.0.0, inside its
// container, where Compose publishes the port on 127.0.0.1 only.
const host = process.env.HOST || "127.0.0.1";

const app = await buildServer();

/** Containers get a TERM on stop; drain in-flight requests before exiting. */
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void (async () => {
      app.log.info(`${signal} received, shutting down`);
      await app.close();
      await prisma.$disconnect();
      process.exit(0);
    })();
  });
}

await app.listen({ port, host });

console.info(`[api] listening on ${host}:${port}`);

/**
 * Workers stop themselves when idle; this starts them again. Right after each
 * job is added, and every minute for the work nobody clicked for: retries,
 * jobs whose worker died. Off without a Fly token, as in
 * local development, where the worker never stops.
 */
const waker = workerWakerFromEnv();
if (waker) {
  jobQueue.onEnqueued(() => waker.nudge());
  setInterval(() => void waker.wake(), 60_000).unref();
  void waker.wake();
  console.info("[api] waking workers on demand");
} else {
  console.info("[api] worker wake-up off (no FLY_WORKER_APP / FLY_WORKER_TOKEN)");
}
