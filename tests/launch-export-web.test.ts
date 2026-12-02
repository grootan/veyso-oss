import { describe, expect, it } from "vitest";
import { launchRows, launchVersionLabel, readyVersions } from "../apps/web/src/launch/launchExportView.js";

const version = (number: number, status: string, request = "First version") =>
  ({ id: `v${number}`, number, status, request }) as never;

describe("a launch film's versions on the Export page", () => {
  it("offers the ready ones, newest first", () => {
    expect(
      readyVersions([version(1, "ready"), version(3, "making"), version(2, "ready"), version(4, "removed")]).map(
        (one: { number: number }) => one.number,
      ),
    ).toEqual([2, 1]);
  });

  it("names each with what it was and the languages it has", () => {
    const view = {
      languages: [
        { code: "ar", downloads: { video: "/a.mp4" } },
        { code: "de", downloads: {} },
      ],
    } as never;
    expect(launchVersionLabel({ number: 2, request: "Make it darker" }, view, true)).toBe(
      "v2 · Make it darker · EN, AR (newest)",
    );
    expect(launchVersionLabel({ number: 1, request: "First version" }, null, false)).toBe("v1 · First version · EN");
    expect(
      launchVersionLabel({ number: 3, request: "Make the opening much punchier and darker please" }, null, false),
    ).toBe("v3 · Make the opening much punchier… · EN");
  });
});

describe("a launch version's rows on the Download tab", () => {
  const language = (code: string, nativeName: string, status: string, downloads: Record<string, string>) =>
    ({ code, nativeName, status, outOfDate: false, downloads }) as never;

  it("lists the English with its named MP4, then each language: ready with its files, or what it is doing", () => {
    const rows = launchRows(
      "/assets/v2.mp4?download",
      {
        languages: [
          language("ar", "العربية", "ready", { video: "/assets/ar.mp4?download", vtt: "/a.vtt", srt: "/a.srt" }),
          language("de", "Deutsch", "voicing", {}),
          language("fr", "Français", "failed", {}),
        ],
      },
      "Zentre AI launch video",
    );
    expect(rows.map((row) => [row.code, row.chip.tone])).toEqual([
      ["en", "ok"],
      ["ar", "ok"],
      ["de", "warn"],
      ["fr", "bad"],
    ]);
    expect(rows[0]!.files).toEqual([
      { label: "MP4", href: "/assets/v2.mp4?download", download: "Zentre-AI-launch-video.mp4" },
    ]);
    expect(rows[1]!.files.map((file) => file.label)).toEqual(["MP4", ".vtt", ".srt"]);
    expect(rows[1]!.files[0]!.download).toBe("Zentre-AI-launch-video-Arabic.mp4");
    expect(rows[2]!.files).toEqual([]);
  });

  it("has no English row before the version's film is there", () => {
    expect(launchRows(null, null, "Film")).toEqual([]);
  });
});
