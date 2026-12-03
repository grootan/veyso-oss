import Fastify from "fastify";
import { pngSize } from "@veyso/core";
import { registerBrandRoutes } from "../src/routes/brand.js";

/**
 * The logo path, against a real website.
 *
 * Everything else about the logo is unit-tested — the mime allowlist, the
 * base64, the SVG sanitiser. What no unit test covers is whether a real site's
 * real logo survives the fetch, the redirect fence and the content-type guess,
 * and that is the part that decides whether a launch video has a mark on it.
 */
const site = process.argv[2] ?? "veyso.io";
const app = Fastify();
await registerBrandRoutes(app);

const response = await app.inject({
  method: "POST",
  url: "/api/brand/from-website",
  payload: { website: site },
});

const body = response.json() as Record<string, unknown>;
const uri = body.logoDataUri as string | null;
console.info(`site:       ${site} -> ${body.website}`);
console.info(`logo url:   ${body.logo ?? "(none)"}`);
if (uri) {
  const mime = uri.slice(5, uri.indexOf(";"));
  const bytes = new Uint8Array(Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64"));
  const size = pngSize(bytes);
  console.info(`logo bytes: ${mime}, ${bytes.length} bytes${size ? `, ${size.width}x${size.height}` : ""}`);
} else {
  console.info("logo bytes: (none)");
}
console.info(`title font: ${body.titleFont ?? "(none)"}`);
console.info(`typeface:   ${JSON.stringify(body.typeface)}`);
await app.close();
