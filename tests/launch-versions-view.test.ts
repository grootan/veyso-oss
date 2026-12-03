import { describe, expect, it } from "vitest";
import {
  GENERIC_VERSION_ERROR,
  toVersionView,
  versionError,
  versionSource,
} from "../apps/api/src/routes/launch-versions.js";

const row = (over = {}) => ({
  id: "v-id",
  number: 2,
  status: "ready",
  request: "Make it darker",
  summary: "I made it darker.",
  durationSeconds: 70,
  videoKey: "renders/a.mp4",
  thumbnailKey: "thumb/a.jpg",
  createdAt: new Date("2026-10-13T10:00:00Z"),
  ...over,
});

describe("a version as the page sees it", () => {
  it("links its film, download and thumbnail", () => {
    expect(toVersionView(row())).toMatchObject({
      videoUrl: "/assets/renders/a.mp4",
      downloadUrl: "/assets/renders/a.mp4?download",
      thumbnailUrl: "/assets/thumb/a.jpg",
    });
  });

  it("names the job making it while it is being made", () => {
    expect(toVersionView(row({ status: "making", jobId: "job-1" })).jobId).toBe("job-1");
    expect(toVersionView(row({ jobId: "job-1" })).jobId).toBeNull();
  });

  it("offers no film for a removed version", () => {
    expect(toVersionView(row({ status: "removed", videoKey: null, thumbnailKey: null }))).toMatchObject({
      videoUrl: null,
      downloadUrl: null,
      thumbnailUrl: null,
    });
  });
});

describe("how a version came about", () => {
  it("reads it from what its job was asked, not from the request text", () => {
    expect(versionSource({ number: 1, request: "First version" }, {})).toBe("first");
    expect(versionSource({ number: 2, request: "Tried again" }, {})).toBe("retry");
    expect(versionSource({ number: 3, request: "Your script edits" }, { script: "New words." })).toBe("script");
    // The customer's words are whatever they typed — even an event's name.
    expect(versionSource({ number: 3, request: "Your script edits" }, { message: "Your script edits" })).toBe("chat");
    // A job from before versions asked for neither.
    expect(versionSource({ number: 4, request: "Your changes" }, {})).toBe("first");
    expect(versionSource({ number: 2, request: "x" }, null)).toBe("first");
  });

  it("reads the payload before the request, so a chat typed 'Tried again' is a chat", () => {
    expect(versionSource({ number: 3, request: "Tried again" }, { message: "Tried again" })).toBe("chat");
    expect(versionSource({ number: 3, request: "Tried again" }, { script: "Tried again." })).toBe("script");
  });

  it("travels on the view", () => {
    expect(toVersionView(row(), { payload: { message: "Make it darker" }, error: null }).source).toBe("chat");
  });
});

describe("why a version could not be made", () => {
  const failed = (error: string | null, errorCode: string | null = "provider_error", status = "failed") => ({
    status,
    error,
    errorCode,
  });

  it("is shown only for a failed version whose job failed or was cancelled", () => {
    expect(versionError("ready", failed("boom"))).toBeNull();
    expect(versionError("failed", null)).toBeNull();
    expect(versionError("failed", failed(null))).toBeNull();
    expect(versionError("failed", failed("The model refused."))).toBe("The model refused.");
    expect(versionError("failed", failed("Stopped.", "conflict", "cancelled"))).toBe("Stopped.");
  });

  it("never shows a completed job's degradation note", () => {
    expect(versionError("failed", failed("Narration fell back to captions.", null, "completed"))).toBeNull();
    expect(versionError("failed", failed("Narration fell back.", "provider_error", "completed"))).toBeNull();
    expect(versionError("failed", failed("Still going", null, "processing"))).toBeNull();
  });

  it("shows only words the code wrote for customers; anything else reads as the generic line", () => {
    expect(versionError("failed", failed("ENOENT: no such file, open '/srv/renders/x.mp4'", null))).toBe(
      GENERIC_VERSION_ERROR,
    );
    expect(versionError("failed", failed("Render failed", "internal_error"))).toBe("Render failed");
  });

  it("keeps the first line and no more than two hundred characters", () => {
    expect(versionError("failed", failed("Render failed\n    at render (renderer.ts:12)"))).toBe("Render failed");
    const long = versionError("failed", failed("x".repeat(500)));
    expect(long?.length).toBeLessThanOrEqual(200);
  });

  it("travels on the view", () => {
    const view = toVersionView(row({ status: "failed" }), { payload: {}, ...failed("Timed out") });
    expect(view.error).toBe("Timed out");
    const raw = toVersionView(row({ status: "failed" }), { payload: {}, ...failed("/tmp/x: EACCES", null) });
    expect(raw.error).toBe(GENERIC_VERSION_ERROR);
  });
});

describe("a version being made carries its progress", () => {
  it("shows its job's step, progress and time left", () => {
    const view = toVersionView(
      row({ status: "making" }),
      { payload: {}, step: "rendering", progress: 0.48 },
      { kind: "estimate", seconds: 420 },
    );
    expect(view).toMatchObject({ step: "rendering", progress: 0.48, eta: { kind: "estimate", seconds: 420 } });
  });

  it("has none once ready", () => {
    expect(toVersionView(row({ status: "ready" }), { payload: {}, step: "done", progress: 1 })).toMatchObject({
      progress: null,
      step: null,
      eta: null,
    });
  });
});
