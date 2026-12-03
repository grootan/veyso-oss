import { describe, expect, it } from "vitest";
import type { LanguageLine, LanguageView, LanguagesView } from "../apps/web/src/api.js";
import {
  anyInProgress,
  blockedMessage,
  discardWording,
  editableLineIds,
  lineCount,
  downloadLinks,
  launchSwitchView,
  offerLabel,
  previousOffer,
  sameLanguages,
  launchVideoUrl,
  languagesPageTarget,
  makeBody,
  raiseBody,
  retryBody,
  reviewMode,
  statusLabel,
  switchable,
  textDirection,
  voiceOnlyNote,
} from "../apps/web/src/languages/languages.js";

function line(overrides: Partial<LanguageLine> = {}): LanguageLine {
  return {
    id: "l1",
    english: "Open the dashboard.",
    text: "Öffne das Dashboard.",
    budget: 4,
    startAt: 0,
    seconds: 2,
    runsLong: false,
    edited: false,
    ...overrides,
  };
}

function language(overrides: Partial<LanguageView> = {}): LanguageView {
  return {
    code: "de",
    name: "German",
    nativeName: "Deutsch",
    direction: "ltr",
    status: "ready",
    outOfDate: false,
    depth: "voice",
    wholeVideo: true,
    texts: [],
    cues: [],
    canRaise: false,
    canRemake: false,
    canDiscard: false,
    lines: [line()],
    runsLong: 0,
    error: null,
    downloads: {},
    ...overrides,
  };
}

describe("statusLabel", () => {
  it("names every status in the customer's words", () => {
    expect(statusLabel(language({ status: "translating" })).text).toBe("Translating…");
    expect(statusLabel(language({ status: "review" })).text).toBe("Script ready — check it");
    expect(statusLabel(language({ status: "voicing" })).text).toBe("Voicing…");
    expect(statusLabel(language({ status: "revoicing" })).text).toBe("Voicing your changes…");
    expect(statusLabel(language({ status: "ready" })).text).toBe("Ready");
    expect(statusLabel(language({ status: "failed" })).text).toBe("Couldn't be made");
  });

  it("says a finished language is out of date when the English changed, but not one still being made", () => {
    expect(statusLabel(language({ status: "ready", outOfDate: true })).text).toBe("Out of date — the English changed");
    expect(statusLabel(language({ status: "review", outOfDate: true })).text).toBe("Out of date — the English changed");
    expect(statusLabel(language({ status: "voicing", outOfDate: true })).text).toBe("Voicing…");
    // A failed one says it failed; trying again makes it from the new English anyway.
    expect(statusLabel(language({ status: "failed", outOfDate: true })).text).toBe("Couldn't be made");
  });

  it("gives each a tone", () => {
    expect(statusLabel(language({ status: "ready" })).tone).toBe("ok");
    expect(statusLabel(language({ status: "review" })).tone).toBe("warn");
    expect(statusLabel(language({ status: "translating" })).tone).toBe("busy");
    expect(statusLabel(language({ status: "failed" })).tone).toBe("bad");
    expect(statusLabel(language({ outOfDate: true })).tone).toBe("warn");
  });
});

const avail = (code: string, nativeName: string, wholeVideo: boolean) =>
  ({ code, name: code, nativeName, direction: "ltr", wholeVideo }) as never;

describe("panel helpers", () => {
  const de = avail("de", "Deutsch", true);
  const hi = avail("hi", "हिन्दी", false);
  const ta = avail("ta", "தமிழ்", false);
  it("says which languages keep the English picture", () => {
    expect(voiceOnlyNote([], "video")).toBeNull();
    expect(voiceOnlyNote([de], "video")).toBeNull();
    expect(voiceOnlyNote([hi], "voice")).toBeNull();
    expect(voiceOnlyNote([de, hi], "video")).toBe(
      "हिन्दी gets the voice and subtitles only. Its video stays in English.",
    );
    expect(voiceOnlyNote([hi, ta], "video")).toBe(
      "हिन्दी and தமிழ் get the voice and subtitles only. Their video stays in English.",
    );
  });
  it("lists only languages the editor can switch to", () => {
    const view = {
      languages: [
        { code: "de", status: "ready", outOfDate: false },
        { code: "fr", status: "translating", outOfDate: false },
        { code: "es", status: "review", outOfDate: false },
        { code: "ja", status: "failed", outOfDate: false },
        { code: "ko", status: "ready", outOfDate: true },
      ],
    } as never;
    expect(switchable(view).map((l) => l.code)).toEqual(["de", "es", "ko"]);
    expect(switchable(null)).toEqual([]);
  });
  it("writes Arabic right to left", () => {
    expect(textDirection("ar")).toBe("rtl");
    expect(textDirection("de")).toBe("ltr");
  });
});

describe("labels", () => {
  it("explains why nothing can be made", () => {
    expect(blockedMessage("no_narration")).toMatch(/no narration/);
    expect(blockedMessage("no_timeline")).toMatch(/editing/);
    expect(blockedMessage("version_not_ready")).toMatch(/not finished/);
    expect(blockedMessage(undefined)).toBeNull();
  });
});

describe("polling", () => {
  it("is on while any language is being made", () => {
    const view = (statuses: LanguageView["status"][]) =>
      ({ languages: statuses.map((status) => language({ status })) }) as Pick<LanguagesView, "languages">;
    expect(anyInProgress(view(["ready", "translating"]))).toBe(true);
    expect(anyInProgress(view(["voicing"]))).toBe(true);
    expect(anyInProgress(view(["revoicing"]))).toBe(true);
    expect(anyInProgress(view(["ready", "review", "failed"]))).toBe(false);
    expect(anyInProgress(null)).toBe(false);
  });
});

describe("script review", () => {
  it("is a review while the script waits, a revoice when a ready language runs long, and nothing otherwise", () => {
    expect(reviewMode(language({ status: "review" }))).toBe("review");
    expect(reviewMode(language({ status: "ready", runsLong: 2 }))).toBe("revoice");
    expect(reviewMode(language({ status: "ready", runsLong: 0 }))).toBeNull();
    expect(reviewMode(language({ status: "ready", runsLong: 2, outOfDate: true }))).toBeNull();
    expect(reviewMode(language({ status: "voicing" }))).toBeNull();
  });

  it("lets every line be edited in review, and only the long ones in a revoice", () => {
    const lines = [line({ id: "a" }), line({ id: "b", runsLong: true })];
    expect([...editableLineIds(language({ status: "review", lines }))]).toEqual(["a", "b"]);
    expect([...editableLineIds(language({ status: "ready", runsLong: 1, lines }))]).toEqual(["b"]);
    expect([...editableLineIds(language({ status: "voicing", lines }))]).toEqual([]);
  });

  it("measures a line in its language's unit", () => {
    expect(lineCount("Öffne das Dashboard jetzt", "de")).toBe(4);
    // Japanese is counted in characters, spaces left out.
    expect(lineCount("ダッシュ ボード", "ja")).toBe(7);
  });
});

describe("discarding", () => {
  it("discards only the update of a made language in review, saying the version it has stays", () => {
    const update = discardWording(language({ status: "review", downloads: { video: "/assets/v.mp4?download" } }));
    expect(update.action).toBe("Discard update");
    expect(update.confirm).toMatch(/version you have stays/);
  });

  it("says what discarding means for a script in review and for a failed language", () => {
    expect(discardWording(language({ status: "review" }))).toEqual({
      action: "Discard",
      confirm: "Discard this script?",
    });
    expect(discardWording(language({ status: "failed" }))).toEqual({
      action: "Discard",
      confirm: "Remove this language?",
    });
  });
});

describe("request bodies", () => {
  it("a demo says its depth; a launch version says its version and never a depth", () => {
    expect(makeBody(["de"], true, "video")).toEqual({ languages: ["de"], review: true, depth: "video" });
    expect(makeBody(["de"], false, "video", "v1")).toEqual({
      languages: ["de"],
      review: false,
      version: "v1",
      depth: "video",
    });
  });
  it("try again carries the row's depth", () => {
    expect(retryBody({ code: "de", depth: "voice" }, true)).toEqual({
      languages: ["de"],
      review: true,
      depth: "voice",
    });
    expect(retryBody({ code: "de", depth: "video" }, true).depth).toBe("video");
    expect(retryBody({ code: "de", depth: "voice" }, true, "v1")).toEqual({
      languages: ["de"],
      review: true,
      version: "v1",
      depth: "voice",
    });
  });
  it("raising asks for the whole video, checked first", () => {
    expect(raiseBody()).toEqual({ review: true, depth: "video" });
  });
});

describe("launchVideoUrl", () => {
  it("plays the language's film when one is chosen", () => {
    expect(launchVideoUrl("/assets/v3.mp4", null)).toBe("/assets/v3.mp4");
    expect(launchVideoUrl("/assets/v3.mp4", { downloads: { video: "/assets/l/de.mp4?download" } } as never)).toBe(
      "/assets/l/de.mp4",
    );
    expect(launchVideoUrl("/assets/v3.mp4", { downloads: {} } as never)).toBe("/assets/v3.mp4");
  });
});

describe("downloadLinks", () => {
  const downloads = {
    video: "/assets/v?download",
    audio: "/assets/a?download",
    vtt: "/assets/vtt?download",
    srt: "/assets/srt?download",
    script: "/assets/s?download",
  };

  it("lists a ready language's files in order, the voice last", () => {
    expect(downloadLinks(language({ downloads })).map((link) => [link.label, link.href])).toEqual([
      ["Video · MP4", "/assets/v?download"],
      ["Subtitles .vtt", "/assets/vtt?download"],
      [".srt", "/assets/srt?download"],
      ["Script", "/assets/s?download"],
      ["Voice", "/assets/a?download"],
    ]);
  });

  it("leaves out what is missing", () => {
    expect(downloadLinks(language({ downloads: { video: "/v" } })).map((link) => link.label)).toEqual(["Video · MP4"]);
  });

  it("offers files while a ready language is revoiced, and none before it is ready", () => {
    expect(downloadLinks(language({ status: "revoicing", downloads }))).toHaveLength(5);
    expect(downloadLinks(language({ status: "review", downloads }))).toEqual([]);
    expect(downloadLinks(language({ status: "failed", downloads }))).toEqual([]);
  });
});

describe("a new launch version's offer", () => {
  const available = [
    { code: "de", name: "German", nativeName: "Deutsch", direction: "ltr" as const },
    { code: "fr", name: "French", nativeName: "Français", direction: "ltr" as const },
    { code: "ja", name: "Japanese", nativeName: "日本語", direction: "ltr" as const },
  ];

  it("offers the previous version's languages, leaving out any that failed", () => {
    const previous = [
      language({ code: "fr", status: "ready" }),
      language({ code: "de", status: "review" }),
      language({ code: "ja", status: "failed" }),
      language({ code: "xx", status: "ready" }),
    ];
    expect(previousOffer(previous, available as never).map((one) => one.code)).toEqual(["de", "fr"]);
    expect(previousOffer([], available as never)).toEqual([]);
  });

  it("says what it makes, and for which version", () => {
    expect(offerLabel(["German", "French"], 3)).toBe("Make German, French for v3 too");
  });

  it("knows the offer is still what is chosen, in any order", () => {
    expect(sameLanguages(["de", "fr"], ["fr", "de"])).toBe(true);
    expect(sameLanguages(["de"], ["fr", "de"])).toBe(false);
  });
});

describe("launchSwitchView", () => {
  it("offers a language to check or one with a film, not a ready one with nothing to play", () => {
    const view = {
      languages: [
        language({ code: "de", status: "ready", downloads: { video: "/v" } }),
        language({ code: "fr", status: "review" }),
        language({ code: "es", status: "ready", downloads: {} }),
        language({ code: "ja", status: "failed" }),
      ],
    } as LanguagesView;
    expect(launchSwitchView(view)?.languages.map((one) => one.code)).toEqual(["de", "fr"]);
    expect(launchSwitchView(null)).toBeNull();
  });
});

describe("the old languages page's address", () => {
  it("sends a launch video to its studio and a product demo to the editor's Languages panel", () => {
    expect(languagesPageTarget("p1", "launch")).toBe("/projects/p1?languages=open");
    expect(languagesPageTarget("p1", "demo")).toBe("/projects/p1/editor?languages=open");
  });
});
