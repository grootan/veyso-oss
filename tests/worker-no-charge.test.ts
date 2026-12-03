import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as providers from "@veyso/providers";

const workerSrc = join(__dirname, "..", "apps", "worker", "src");
const workerSources = readdirSync(workerSrc, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".ts"))
  .map((file) => ({ file, text: readFileSync(join(workerSrc, file), "utf8") }));

describe("the worker without billing", () => {
  it("the worker has no charging or duration limit", () => {
    expect(workerSources.length).toBeGreaterThan(0);
    const pattern =
      /requireDurationAllowed|chargeProcessing|chargeExport|chargeServerRender|chargeLaunchVideo|from "\.\/billing\.js"/;
    expect(workerSources.filter((s) => pattern.test(s.text)).map((s) => s.file)).toEqual([]);
  });

  it("a finished job sends no email", () => {
    expect("createEmailProvider" in providers).toBe(false);
    expect(workerSources.filter((s) => /\.\/notify\.js/.test(s.text)).map((s) => s.file)).toEqual([]);
  });
});
