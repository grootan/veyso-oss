import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { browserEta } from "../apps/web/src/lib/eta.js";

const web = (path: string) => readFileSync(join(import.meta.dirname ?? __dirname, "../apps/web/src", path), "utf8");

describe("a browser export's time left", () => {
  it("comes from Remotion's own estimate", () => {
    expect(browserEta(90_000)).toEqual({ kind: "estimate", seconds: 90 });
    expect(browserEta(null)).toEqual({ kind: "unknown" });
  });
});

describe("the fixed guesses are gone", () => {
  it("from the launch studio", () => {
    expect(web("launch/LaunchStudio.tsx")).not.toContain("about ten minutes");
  });

  it("from the server export", () => {
    expect(web("routes/Render.tsx")).not.toContain("roughly as long as the video itself");
  });

  it("from the dashboard card", () => {
    expect(web("routes/Dashboard.tsx")).not.toContain("a few minutes — it will appear here");
  });

  it("and every long wait uses the shared progress line", () => {
    for (const file of ["routes/ProjectOverview.tsx", "routes/Render.tsx", "launch/LaunchStudio.tsx"]) {
      expect(web(file), file).toContain("<ProgressLine");
    }
  });

  it("keeps the browser export's warning", () => {
    expect(web("routes/Render.tsx")).toContain("BROWSER_NOTE");
  });
});
