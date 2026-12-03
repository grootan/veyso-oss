import { describe, expect, it } from "vitest";
import { launchNarrationSchema, launchScriptSections, trimSectionsToBudget } from "@veyso/core";

const parts = [
  "Reports take weeks.",
  "Every request queues.",
  "Meet dashrendr.",
  "Connect. Pick. Share.",
  "Hours, not weeks.",
  "dashrendr.com",
];

describe("a six-part launch script", () => {
  it("is read tolerantly: any number of parts makes a read, only an empty or tiny one does not", () => {
    expect(launchNarrationSchema.safeParse({ sections: parts }).success).toBe(true);
    // Five or seven parts still make a voice — just not one the picture can be placed by.
    expect(launchNarrationSchema.safeParse({ sections: parts.slice(0, 5) }).success).toBe(true);
    expect(launchNarrationSchema.safeParse({ sections: [...parts, "One more."] }).success).toBe(true);
    const oneEmpty = launchNarrationSchema.safeParse({ sections: [...parts.slice(0, 5), "  "] });
    expect(oneEmpty.success && oneEmpty.data.sections).toEqual(parts.slice(0, 5));
    expect(launchNarrationSchema.safeParse({ sections: ["", " ", "", "", "", ""] }).success).toBe(false);
    expect(launchNarrationSchema.safeParse({ sections: ["Hi.", "", "", "", "", ""] }).success).toBe(false);
    expect(launchNarrationSchema.safeParse({ sections: [] }).success).toBe(false);
  });

  it("is joined into paragraphs when it fits", () => {
    const script = trimSectionsToBudget(parts, 100);
    expect(launchScriptSections(script)).toEqual(parts);
  });

  it("is trimmed from the close backwards, a sentence at a time", () => {
    const long = [...parts.slice(0, 4), "Hours, not weeks. Days, not months. Minutes, not hours.", "dashrendr.com"];
    const script = trimSectionsToBudget(long, 16);
    expect(script.split(/\s+/).length).toBeLessThanOrEqual(16);
    expect(launchScriptSections(script)[0]).toBe("Reports take weeks.");
    expect(script.startsWith(parts.slice(0, 4).join("\n\n"))).toBe(true);
  });

  it("is never trimmed to nothing", () => {
    const huge = `${Array.from({ length: 400 }, () => "word").join(" ")}.`;
    const script = trimSectionsToBudget([huge, "b.", "c.", "d.", "e.", "f."], 30);
    expect(script.trim()).not.toBe("");
    expect(script.split(/\s+/).length).toBeLessThanOrEqual(30);
  });

  it("keeps every part, and cuts the longest sentence's words when each part is down to one", () => {
    const first = `${Array.from({ length: 40 }, () => "word").join(" ")}.`;
    const script = trimSectionsToBudget([first, "Kept.", "Kept.", "Kept.", "Kept.", "Kept."], 12);
    expect(script).toBe(
      `${Array.from({ length: 7 }, () => "word").join(" ")}.\n\nKept.\n\nKept.\n\nKept.\n\nKept.\n\nKept.`,
    );
  });

  it("never empties a part to fit, the close included", () => {
    const script = trimSectionsToBudget(
      ["Short one.", "Another short one here.", "Not gone for good now.", "x.", "y.", "z."],
      6,
    );
    expect(launchScriptSections(script)).toHaveLength(6);
    expect(script.split(/\s+/).length).toBeLessThanOrEqual(6);
    expect(launchScriptSections(script).at(-1)).toBe("z.");
  });

  it("keeps all six parts and the close when a draft runs a few words over", () => {
    const draft = [
      "Reports take weeks. Nobody waits that long.",
      "Every request queues behind the last one.",
      "Meet dashrendr.",
      "Connect your data. Pick a chart. Share the link.",
      "Hours, not weeks. Teams ship faster.",
      "Try dashrendr today.",
    ];
    const words = draft.join(" ").split(/\s+/).length;
    const script = trimSectionsToBudget(draft, words - 3);
    expect(launchScriptSections(script)).toHaveLength(6);
    expect(launchScriptSections(script).at(-1)).toBe("Try dashrendr today.");
    expect(script.split(/\s+/).length).toBeLessThanOrEqual(words - 3);
  });

  it("is returned as written when it fits, pauses and all", () => {
    const written = [
      "Reports take weeks. [1s]",
      "  Every request queues.  ",
      "Meet dashrendr.",
      "Connect. [1s] Pick. Share.",
      "Hours, not weeks.",
      "dashrendr.com",
    ];
    expect(trimSectionsToBudget(written, 100)).toBe(written.map((one) => one.trim()).join("\n\n"));
  });

  it("cuts the longest sentence's words when every part is one sentence and still too long", () => {
    const long = [
      "One two three four five six seven eight nine ten.",
      "Problem here.",
      "Turn here.",
      "Product here.",
      "Proof here.",
      "Close here.",
    ];
    const script = trimSectionsToBudget(long, 14);
    const sections = launchScriptSections(script);
    expect(sections).toHaveLength(6);
    expect(sections[0]).toBe("One two three four.");
    expect(sections.slice(1)).toEqual(long.slice(1));
    expect(script.split(/\s+/).length).toBeLessThanOrEqual(14);
  });
});
