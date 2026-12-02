import { describe, expect, it } from "vitest";
import { exportButtonLabel } from "../apps/web/src/routes/Render.js";

describe("the export button", () => {
  it("says it is rendering while this browser renders, not that it is queueing", () => {
    // The report: the progress box said "Rendering your video – 10%" while the
    // button said "Queueing…", because the whole browser render ran inside the
    // button's starting state.
    expect(exportButtonLabel({ running: false, starting: true, here: { uploading: false } })).toBe("Rendering…");
  });

  it("says it is saving once the browser render is uploading", () => {
    expect(exportButtonLabel({ running: false, starting: true, here: { uploading: true } })).toBe("Saving…");
  });

  it("still says it is queueing while a server export is being handed to a worker", () => {
    expect(exportButtonLabel({ running: false, starting: true, here: null })).toBe("Queueing…");
  });

  it("says it is exporting while a server export runs, and offers to export otherwise", () => {
    expect(exportButtonLabel({ running: true, starting: false, here: null })).toBe("Exporting…");
    expect(exportButtonLabel({ running: false, starting: false, here: null })).toBe("Export video");
  });
});
