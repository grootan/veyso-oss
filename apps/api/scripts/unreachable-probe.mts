import Fastify from "fastify";
import { registerBrandRoutes } from "../src/routes/brand.js";
import { registerErrorHandler } from "../src/errors.js";

/** A host that does not resolve must say so, not "something went wrong". */
const app = Fastify();
registerErrorHandler(app);
await registerBrandRoutes(app);

for (const website of ["this-host-does-not-exist-veyso.invalid", "veyso.io"]) {
  const response = await app.inject({ method: "POST", url: "/api/brand/from-website", payload: { website } });
  const body = response.json() as Record<string, unknown>;
  console.info(
    `${website.padEnd(42)} ${response.statusCode} ${body.code ?? ""} ${String(body.error ?? "").slice(0, 60)}`,
  );
}
await app.close();
