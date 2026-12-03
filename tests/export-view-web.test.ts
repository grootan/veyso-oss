import { describe, expect, it } from "vitest";
import {
  exportMeta,
  exportedWhen,
  qualityChoices,
  rowChip,
  tabAfter,
  tabFromQuery,
  videoLength,
} from "../apps/web/src/render/exportView.js";
import { CANNOT_RENDER_HERE } from "../apps/web/src/render/languageExports.js";
import { offeredPresets } from "../apps/web/src/render/presets.js";

describe("the export panel's tabs", () => {
  it("opens the tab ?tab= asks for, and Download otherwise", () => {
    expect(tabFromQuery("share")).toBe("share");
    // Views is its own page now: an old ?tab=views link lands on Download.
    expect(tabFromQuery("views")).toBe("download");
    expect(tabFromQuery("download")).toBe("download");
    expect(tabFromQuery(null)).toBe("download");
    expect(tabFromQuery("nonsense")).toBe("download");
  });

  it("moves between tabs with the arrow keys, wrapping at both ends", () => {
    expect(tabAfter("download", "ArrowRight")).toBe("share");
    expect(tabAfter("share", "ArrowRight")).toBe("download");
    expect(tabAfter("download", "ArrowLeft")).toBe("share");
    expect(tabAfter("share", "Home")).toBe("download");
    expect(tabAfter("download", "End")).toBe("share");
    expect(tabAfter("share", "Enter")).toBeNull();
  });
});

describe("a video row's chip", () => {
  const english = { code: null, state: "not-exported" as const, outOfDate: false };
  const german = { code: "de", state: "exported" as const, outOfDate: false };

  it("says exported or not when nothing is running", () => {
    expect(rowChip(english, undefined, true)).toEqual({ label: "Not exported", tone: "muted" });
    expect(rowChip(german, undefined, true)).toEqual({ label: "Exported", tone: "ok" });
  });

  it("says out of date before exported", () => {
    expect(rowChip({ ...german, outOfDate: true }, undefined, true)).toEqual({ label: "Out of date", tone: "warn" });
  });

  it("follows a running export: waiting, rendering, saving, on our servers", () => {
    expect(rowChip(german, { phase: "waiting" }, true).label).toBe("Waiting");
    expect(rowChip(german, { phase: "rendering", progress: 0.42 }, true)).toEqual({
      label: "Rendering · 42%",
      tone: "busy",
      progress: 0.42,
    });
    expect(rowChip(german, { phase: "saving", progress: 0.5 }, true).label).toBe("Saving · 50%");
    expect(rowChip(english, { phase: "rendering", progress: 0.1, where: "servers" }, null).label).toBe(
      "On our servers · 10%",
    );
  });

  it("says why a render failed on its own line", () => {
    expect(rowChip(german, { phase: "failed", message: "Stopped before it finished." }, true)).toEqual({
      label: "Didn't finish",
      tone: "bad",
      detail: "Stopped before it finished.",
    });
  });

  it("says a language can't render in this browser, but never the English", () => {
    expect(rowChip(german, undefined, false)).toEqual({
      label: "Can't render here",
      tone: "muted",
      detail: CANNOT_RENDER_HERE,
    });
    expect(rowChip(english, undefined, false).label).toBe("Not exported");
  });
});

describe("the quality cards", () => {
  it("offers the sizes that can be picked as cards and folds 4K into one line", () => {
    const { cards, comingSoon } = qualityChoices(offeredPresets({ width: 1920, height: 1080 }));
    expect(cards.map(({ option }) => option.label)).toEqual(["1080p · 30fps", "1080p · 60fps", "720p · 30fps"]);
    expect(cards.map(({ index }) => index)).toEqual([0, 1, 2]);
    expect(comingSoon).toBe("4K is coming soon.");
  });

  it("says nothing is coming when nothing is", () => {
    const { cards, comingSoon } = qualityChoices(offeredPresets({ width: 1080, height: 1920 }));
    expect(cards).toHaveLength(3);
    expect(comingSoon).toBeNull();
  });
});

describe("the line under the title", () => {
  const now = new Date(2026, 9, 14, 18, 0);

  it("says when it was exported, plainly", () => {
    expect(exportedWhen(new Date(2026, 9, 14, 17, 2), now)).toBe("today 17:02");
    expect(exportedWhen(new Date(2026, 9, 13, 9, 4), now)).toBe("yesterday 09:04");
    expect(exportedWhen(new Date(2026, 9, 3, 17, 2), now)).toBe("3 Oct 17:02");
    expect(exportedWhen(new Date(2025, 9, 3, 17, 2), now)).toBe("3 Oct 2025 17:02");
  });

  it("joins duration, size, frame rate and when", () => {
    expect(
      exportMeta({
        duration: "5:12",
        width: 1920,
        height: 1080,
        fps: 30,
        exportedAt: new Date(2026, 9, 14, 17, 2),
        now,
      }),
    ).toBe("5:12 · 1920×1080 · 30 fps · Exported today 17:02");
    expect(exportMeta({ duration: null, width: 1280, height: 720, fps: 60, exportedAt: null, now })).toBe(
      "1280×720 · 60 fps",
    );
  });
});

describe("a video's length", () => {
  it("is minutes and seconds, with hours when it has them", () => {
    expect(videoLength(312.67)).toBe("5:13");
    expect(videoLength(20)).toBe("0:20");
    expect(videoLength(3727)).toBe("1:02:07");
    expect(videoLength(Number.NaN)).toBe("0:00");
  });
});
