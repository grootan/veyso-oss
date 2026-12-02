import { describe, expect, it } from "vitest";
import {
  exportLabel,
  languageBar,
  previewTimeline,
  keepsSelection,
  revoiceCount,
  switchOptions,
  textLength,
  textsEditable,
} from "../apps/web/src/editor/languageView.js";
import { textDirection } from "../apps/web/src/languages/languages.js";
import { timelineSchema } from "@veyso/core";

const base = timelineSchema.parse({
  sections: { body: { id: "body", type: "body", assetKey: "r.mp4", duration: 10 } },
  audio: [],
});
const de = {
  code: "de",
  name: "German",
  nativeName: "Deutsch",
  depth: "video",
  outOfDate: false,
  lines: [],
  texts: [],
  cues: [],
} as never;

describe("the editor's language view", () => {
  it("shows the English timeline for English, and the language's timeline otherwise", () => {
    expect(previewTimeline(base, null)).toBe(base);
    expect(previewTimeline(base, de)).not.toBe(base);
  });
  it("says what can be edited, and that an out-of-date language needs an update", () => {
    expect(languageBar(de).text).toBe(
      "Viewing Deutsch. Edit the German words here. Cuts, timing and zooms are shared with English. Change them in EN, and Deutsch offers an update.",
    );
    expect(languageBar({ ...(de as object), outOfDate: true } as never).text).toMatch(
      /The English changed after Deutsch was made\. Update it to match\.$/,
    );
  });
  it("splits the bar into its bold lead and the rest", () => {
    const bar = languageBar(de);
    expect(bar.lead).toBe("Viewing Deutsch.");
    expect(`${bar.lead} ${bar.rest}`).toBe(bar.text);
  });
  it("names the export after the language", () => {
    expect(exportLabel(null)).toBe("Export");
    expect(exportLabel(de)).toBe("Export Deutsch");
  });
});

describe("what a language view lets you edit", () => {
  const view = (overrides: Record<string, unknown>) =>
    ({ status: "ready", depth: "video", outOfDate: false, lines: [], ...overrides }) as never;

  it("lets the words on screen be edited only for a whole-video language in review or ready, made from today's English", () => {
    expect(textsEditable(view({}))).toBe(true);
    expect(textsEditable(view({ status: "review" }))).toBe(true);
    expect(textsEditable(view({ depth: "voice" }))).toBe(false);
    expect(textsEditable(view({ status: "voicing" }))).toBe(false);
    expect(textsEditable(view({ outOfDate: true }))).toBe(false);
    // A launch film's words are in its picture once it is voiced.
    expect(textsEditable(view({}), true)).toBe(false);
    expect(textsEditable(view({ status: "review" }), true)).toBe(true);
  });

  it("counts the edited lines a free revoice would speak, only once ready and up to date", () => {
    const lines = [{ edited: true }, { edited: false }, { edited: true }];
    expect(revoiceCount(view({ lines }))).toBe(2);
    expect(revoiceCount(view({ lines, status: "review" }))).toBe(0);
    expect(revoiceCount(view({ lines, outOfDate: true }))).toBe(0);
  });

  it("counts screen text in characters, as its limit does", () => {
    expect(textLength("Grüße")).toBe(5);
    expect(textLength("日本語")).toBe(3);
  });

  it("writes Arabic right to left, and German left to right", () => {
    expect(textDirection("ar")).toBe("rtl");
    expect(textDirection("de")).toBe("ltr");
  });
});

describe("which language stays selected", () => {
  const view = (statuses: Record<string, string>) =>
    ({
      languages: Object.entries(statuses).map(([code, status]) => ({ code, status, outOfDate: false })),
    }) as never;

  it("keeps a language that can be looked at, out of date included", () => {
    expect(keepsSelection(view({ de: "ready" }), "de")).toBe(true);
    expect(keepsSelection(view({ de: "review" }), "de")).toBe(true);
    const stale = { languages: [{ code: "de", status: "ready", outOfDate: true }] } as never;
    expect(keepsSelection(stale, "de")).toBe(true);
  });

  it("keeps a language being voiced or revoiced while it is shown", () => {
    expect(keepsSelection(view({ de: "voicing" }), "de")).toBe(true);
    expect(keepsSelection(view({ de: "revoicing" }), "de")).toBe(true);
  });

  it("lets go of a language that failed or is gone", () => {
    expect(keepsSelection(view({ de: "failed" }), "de")).toBe(false);
    expect(keepsSelection(view({ es: "ready" }), "de")).toBe(false);
  });

  it("lists every language being made, in the view's order", () => {
    const languages = view({ de: "voicing", es: "ready", fr: "translating" });
    expect(switchOptions(languages, "de").map((one) => one.code)).toEqual(["de", "es", "fr"]);
    expect(switchOptions(languages, null).map((one) => one.code)).toEqual(["de", "es", "fr"]);
  });
});
