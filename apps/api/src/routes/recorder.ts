import type { FastifyInstance } from "fastify";

export async function registerRecorderRoutes(app: FastifyInstance) {
  /**
   * What the popup asks before it asks anything of you.
   *
   * Answers two things in one call: that this is a Veyso, and that it is
   * reachable from the browser. Asking first is what lets a mistyped address
   * fail on the address step rather than on a later one.
   */
  app.get("/api/recorder/ping", async () => ({ ok: true }));
}
