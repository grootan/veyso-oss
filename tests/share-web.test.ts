import { describe, expect, it } from "vitest";
import {
  dropOff,
  embedCode,
  emailsFilename,
  linkUrl,
  shareRefreshKey,
  startsInChoice,
  startsInOptions,
  startsInValue,
  versionNote,
} from "../apps/web/src/share/shareView.js";

describe("the link and the embed code", () => {
  it("makes the link, with a language only when one is asked for", () => {
    expect(linkUrl("https://veyso.example.com", "k7Qm2xPa9c", null)).toBe("https://veyso.example.com/v/k7Qm2xPa9c");
    expect(linkUrl("https://veyso.example.com", "k7Qm2xPa9c", "de")).toBe(
      "https://veyso.example.com/v/k7Qm2xPa9c?lang=de",
    );
  });

  it("makes the iframe", () => {
    expect(embedCode("https://veyso.example.com", "k7Qm2xPa9c", null)).toBe(
      '<iframe src="https://veyso.example.com/e/k7Qm2xPa9c" style="width:100%;aspect-ratio:16/9;border:0" allow="autoplay; fullscreen" allowfullscreen></iframe>',
    );
    expect(embedCode("https://veyso.example.com", "k7Qm2xPa9c", "de")).toContain(
      'src="https://veyso.example.com/e/k7Qm2xPa9c?lang=de"',
    );
  });
});

describe("versionNote", () => {
  const v = (number: number) => ({ id: `id${number}`, number });
  it("says when the chosen version was removed", () => {
    expect(versionNote({ chosen: v(3), playing: v(5), ready: [v(5)] })).toBe("v3 was removed, now sharing v5");
  });
  it("is silent when chosen is playing, nothing was chosen, or it is a demo", () => {
    expect(versionNote({ chosen: v(5), playing: v(5), ready: [v(5)] })).toBeNull();
    expect(versionNote({ chosen: null, playing: v(5), ready: [v(5)] })).toBeNull();
    expect(versionNote(null)).toBeNull();
  });
});

describe("dropOff", () => {
  it("turns the quarters into bars of the views", () => {
    const stats = {
      views: 10,
      uniqueViewers: 8,
      averagePercent: 55,
      reached: { 25: 8, 50: 6, 75: 3, 100: 1 },
      byLanguage: {},
      bySurface: { link: 10, embed: 0 },
    };
    expect(dropOff(stats)).toEqual([
      { label: "25%", count: 8, percent: 80 },
      { label: "50%", count: 6, percent: 60 },
      { label: "75%", count: 3, percent: 30 },
      { label: "100%", count: 1, percent: 10 },
    ]);
  });
  it("is zero with no views", () => {
    const stats = {
      views: 0,
      uniqueViewers: 0,
      averagePercent: 0,
      reached: { 25: 0, 50: 0, 75: 0, 100: 0 },
      byLanguage: {},
      bySurface: { link: 0, embed: 0 },
    };
    expect(dropOff(stats).map((row) => row.percent)).toEqual([0, 0, 0, 0]);
  });
});

describe("emailsFilename", () => {
  it("names the file after the project, without characters a file cannot hold", () => {
    expect(emailsFilename("Acme onboarding")).toBe("Acme onboarding-emails.csv");
    expect(emailsFilename('a/b\\c:d*e?f"g<h>i|j')).toBe("abcdefghij-emails.csv");
    expect(emailsFilename("///")).toBe("project-emails.csv");
  });
});

describe("shareRefreshKey", () => {
  const language = (video?: string) => ({ downloads: video ? { video } : {} }) as never;
  it("changes with the film and with each language that gets a video", () => {
    const none = shareRefreshKey(null, null);
    const exported = shareRefreshKey("/assets/a.mp4", null);
    expect(exported).not.toBe(none);
    const one = shareRefreshKey("/assets/a.mp4", { languages: [language("/de.mp4"), language()] });
    expect(one).not.toBe(exported);
    const two = shareRefreshKey("/assets/a.mp4", { languages: [language("/de.mp4"), language("/fr.mp4")] });
    expect(two).not.toBe(one);
    expect(shareRefreshKey("v5", null)).not.toBe(shareRefreshKey("v6", null));
  });
  it("stays the same while nothing new is exported", () => {
    const view = { languages: [language("/de.mp4"), language()] };
    expect(shareRefreshKey("/assets/a.mp4", view)).toBe(shareRefreshKey("/assets/a.mp4", { ...view }));
  });
});

describe("the one Starts in select", () => {
  const languages = [
    { code: "en", nativeName: "English" },
    { code: "ar", nativeName: "العربية" },
  ];

  it("offers the viewer's language, English, then each other exported language", () => {
    expect(startsInOptions(languages)).toEqual([
      { value: "viewer", label: "Viewer's language" },
      { value: "source", label: "English" },
      { value: "lang:ar", label: "العربية", lang: "ar" },
    ]);
  });

  it("maps each choice to the saved setting and the language for the link", () => {
    expect(startsInChoice("viewer")).toEqual({ startIn: "viewer", lang: null });
    expect(startsInChoice("source")).toEqual({ startIn: "source", lang: null });
    expect(startsInChoice("lang:ar")).toEqual({ startIn: "viewer", lang: "ar" });
  });

  it("shows the saved setting, or the language fixed in this browser while it still applies", () => {
    expect(startsInValue("viewer", null, languages)).toBe("viewer");
    expect(startsInValue("source", null, languages)).toBe("source");
    expect(startsInValue("viewer", "ar", languages)).toBe("lang:ar");
    // Saved as always English elsewhere: the saved setting wins.
    expect(startsInValue("source", "ar", languages)).toBe("source");
    // A language no longer exported, or English itself, is not a choice of its own.
    expect(startsInValue("viewer", "de", languages)).toBe("viewer");
    expect(startsInValue("viewer", "en", languages)).toBe("viewer");
  });
});
