import { describe, expect, it } from "vitest";
import {
  CANNOT_RENDER_HERE,
  LANGUAGE_CHANGED,
  cannotRenderNotice,
  exportCountLabel,
  exportFilename,
  exportQueue,
  exportRows,
  initialChecked,
  nextExport,
  playerChoices,
  startExport,
  stopExport,
  subtitleTrack,
} from "../apps/web/src/render/languageExports.js";

describe("export rows", () => {
  it("lists English first, then each ready language with its depth and state", () => {
    const view = {
      languages: [
        {
          code: "de",
          nativeName: "Deutsch",
          status: "ready",
          outOfDate: false,
          depth: "video",
          downloads: { vtt: "/v", srt: "/s", script: "/t" },
        },
        {
          code: "fr",
          nativeName: "Français",
          status: "ready",
          outOfDate: false,
          depth: "voice",
          downloads: { video: "/m" },
        },
        {
          code: "ja",
          nativeName: "日本語",
          status: "ready",
          outOfDate: true,
          depth: "video",
          downloads: { video: "/j" },
        },
        { code: "es", nativeName: "Español", status: "translating", outOfDate: false, depth: "video", downloads: {} },
      ],
    } as never;
    expect(exportRows(view).map((r) => [r.code, r.label, r.depthLabel, r.state, r.outOfDate])).toEqual([
      [null, "English", "Original", "not-exported", false],
      ["de", "Deutsch", "Whole video", "not-exported", false],
      ["fr", "Français", "Voice and subtitles", "exported", false],
      // Out of date is still ready and exported as it is.
      ["ja", "日本語", "Whole video", "exported", true],
    ]);
    expect(exportRows(view)[1]!.extras.map((e) => e.label)).toEqual([".vtt", ".srt", "Script"]);
  });
  it("names each file for its language", () => {
    expect(exportFilename("Acme onboarding demo", null)).toMatch(/\.mp4$/);
    expect(exportFilename("Acme onboarding demo", "de")).toBe("Acme-onboarding-demo-German.mp4");
  });
  it("checks the English by default, or only the language the page was opened for", () => {
    const rows = exportRows({
      languages: [
        { code: "de", nativeName: "Deutsch", status: "ready", outOfDate: false, depth: "video", downloads: {} },
        { code: "ja", nativeName: "日本語", status: "ready", outOfDate: true, depth: "video", downloads: {} },
      ],
    } as never);
    expect(initialChecked(rows, null)).toEqual([""]);
    expect(initialChecked(rows, "de")).toEqual(["de"]);
    expect(initialChecked(rows, "xx")).toEqual([""]);
    // Out of date: still pre-checked, since it can be exported as it is.
    expect(initialChecked(rows, "ja")).toEqual(["ja"]);
  });

  it("says at the top when the language the page was opened for can't be rendered in this browser", () => {
    const rows = exportRows({
      languages: [
        { code: "de", nativeName: "Deutsch", status: "ready", outOfDate: false, depth: "video", downloads: {} },
      ],
    } as never);
    expect(cannotRenderNotice(rows, "de", false)).toBe("This browser can't render Deutsch — use Chrome on a computer.");
    expect(cannotRenderNotice(rows, "de", true)).toBeNull();
    expect(cannotRenderNotice(rows, "de", null)).toBeNull();
    expect(cannotRenderNotice(rows, null, false)).toBeNull();
    expect(cannotRenderNotice(rows, "xx", false)).toBeNull();
  });
  it("counts the videos on the button", () => {
    expect(exportCountLabel(0)).toBe("Pick a video");
    expect(exportCountLabel(1)).toBe("Export video");
    expect(exportCountLabel(3)).toBe("Export 3 videos");
  });
});

describe("the export queue", () => {
  const rows = exportRows({
    languages: [
      { code: "de", nativeName: "Deutsch", status: "ready", outOfDate: false, depth: "video", downloads: {} },
      { code: "fr", nativeName: "Français", status: "ready", outOfDate: false, depth: "voice", downloads: {} },
      { code: "ja", nativeName: "日本語", status: "ready", outOfDate: true, depth: "video", downloads: {} },
    ],
  } as never);

  it("makes the English first, then the checked languages in the rows' order", () => {
    expect(exportQueue(["fr", "", "de"], rows, true)).toEqual(["", "de", "fr"]);
    // An out-of-date language is exported as it is; an unknown code never is.
    expect(exportQueue(["ja", "xx", "fr"], rows, null)).toEqual(["fr", "ja"]);
  });

  it("leaves the languages out when this browser can't render here, and keeps the English", () => {
    expect(exportQueue(["", "de", "fr"], rows, false)).toEqual([""]);
    const state = nextExport(startExport(["de", "fr"]), "cannot");
    expect(state.runs.de).toEqual({ phase: "failed", message: CANNOT_RENDER_HERE });
  });

  it("says a language changed under a 409 and goes on with the next row", () => {
    const state = nextExport(startExport(["de", "fr"]), "changed");
    expect(state.runs.de).toEqual({ phase: "failed", message: LANGUAGE_CHANGED });
    expect(state.queue).toEqual(["fr"]);
    expect(state.runs.fr).toEqual({ phase: "waiting" });
    const done = nextExport(state, "done");
    expect(done.queue).toEqual([]);
    expect(done.runs.fr).toBeUndefined();
  });

  it("drops the waiting rows when stopped", () => {
    const state = nextExport(startExport(["de", "fr", "es"]), "stopped");
    expect(state.queue).toEqual([]);
    expect(state.runs.de?.phase).toBe("failed");
    expect(state.runs.fr).toBeUndefined();
    expect(state.runs.es).toBeUndefined();
    const between = stopExport(startExport(["de", "fr"]));
    expect(between).toEqual({ queue: [], runs: {} });
  });
});

describe("the export player's choices", () => {
  const english = { url: "/assets/e.mp4", downloadUrl: "/assets/e.mp4?download", filename: "Demo.mp4", sizeBytes: 100 };
  const language = (code: string, nativeName: string, video?: string) =>
    ({
      code,
      nativeName,
      cues: [{ id: "1", start: 0, end: 1.5, text: `${code} line` }],
      downloads: video ? { video, vtt: "/v" } : { vtt: "/v" },
    }) as never;

  it("offers the English, then each language with an exported MP4, playing the file rather than downloading it", () => {
    const view = {
      languages: [
        language("de", "Deutsch", "/assets/de.mp4?download"),
        language("fr", "Français"),
        language("ar", "العربية", "/assets/ar.mp4?download"),
      ],
    };
    const choices = playerChoices(english, view, "Demo");
    expect(choices.map((choice) => choice.code)).toEqual([null, "de", "ar"]);
    expect(choices[1]).toMatchObject({
      label: "Deutsch",
      src: "/assets/de.mp4",
      downloadUrl: "/assets/de.mp4?download",
      filename: "Demo-German.mp4",
      sizeBytes: null,
    });
    expect(choices[0]).toMatchObject({ src: "/assets/e.mp4", filename: "Demo.mp4", sizeBytes: 100, cues: [] });
  });

  it("offers the languages alone when the English was never exported, and nothing without a view", () => {
    const view = { languages: [language("de", "Deutsch", "/assets/de.mp4?download")] };
    expect(playerChoices(null, view, "Demo").map((choice) => choice.code)).toEqual(["de"]);
    expect(playerChoices(null, null, "Demo")).toEqual([]);
  });

  it("names the English after the project when its export has no name", () => {
    expect(playerChoices({ ...english, filename: null }, null, "Demo")[0]?.filename).toBe("Demo.mp4");
  });

  it("turns a language's cues into a WebVTT track, and none without cues", () => {
    expect(subtitleTrack([{ id: "1", start: 0, end: 1.5, text: "Hallo <Welt>" }])).toBe(
      "WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHallo &lt;Welt>\n",
    );
    expect(subtitleTrack([])).toBeNull();
  });
});
