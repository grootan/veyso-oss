import { describe, expect, it } from "vitest";
import { generatedPageShim, keepsScreenMarks, readScreenWords, screenWordLength, screenWordsCore } from "@veyso/core";

type Words = { map: Record<string, string>; typed: string[] };
const words = new Function(`${screenWordsCore}; return veysoWords;`)() as {
  norm: (text: string) => string;
  cursor: (text: string) => { text: string; cursor: string };
  shape: (text: string) => { key: string; nums: string[] };
  pieces: (translation: string, count: number) => { gaps: string[]; inner: string[] } | null;
  lookup: (words: Words, text: string) => string | null;
  make: (entries: [string, string, boolean?][]) => Words;
  settle: (seen: string[], passing: string[], typed: string[]) => { text: string; typed: boolean }[];
};

describe("the words on a generated page", () => {
  const de = words.make([
    ["Confidential client files", "Vertrauliche Mandantenakten", true],
    ["{1} invoices sent", "{1} Rechnungen verschickt"],
    ["Saved {1} of {2}", "Gespeichert"],
    ["Zentre", "Zentre"],
    ["Zentre keeps client files safe", "Zentre schützt Mandantenakten"],
    ["Plan", "Plan"],
    ["Planning made simple", "Planung leicht gemacht", true],
    ["Get started today", "Heute loslegen", true],
    ["Get the app", "App holen", true],
  ]);

  it("parses as script", () => {
    expect(() => new Function(generatedPageShim)).not.toThrow();
  });

  it("matches a text whole, whitespace aside", () => {
    expect(words.lookup(de, words.norm("  Confidential \n client files "))).toBe("Vertrauliche Mandantenakten");
    expect(words.lookup(de, "Something else")).toBeNull();
  });

  it("keys a text by its shape, so a counter is one text, and puts the numbers back", () => {
    expect(words.shape("1,204 invoices sent")).toEqual({ key: "{1} invoices sent", nums: ["1,204"] });
    expect(words.lookup(de, "1,204 invoices sent")).toBe("1,204 Rechnungen verschickt");
  });

  it("leaves a text in English when its translation lost a number", () => {
    expect(words.lookup(de, "Saved 3 of 9")).toBe("Saved 3 of 9");
  });

  it("matches a kept name as itself, never as the start of a longer text", () => {
    expect(words.lookup(de, "Zentre")).toBe("Zentre");
    expect(words.lookup(de, "Plan")).toBe("Plan");
  });

  it("shows a share of the translation only for a text seen typed, and only when one text starts so", () => {
    const typed = words.lookup(de, "Confidential");
    expect(typed).toBe("Vertrauliche Mandantenakten".slice(0, typed!.length));
    expect(words.lookup(de, "Zentre keeps")).toBeNull();
    expect(words.lookup(de, "Get")).toBeNull();
    expect(words.lookup(de, "Get the")).toBe("App ho");
  });

  it("keeps a text seen on its way to a longer one only when it also stood alone", () => {
    const seen = ["Confidential", "Confidential client files", "Zentre", "Zentre keeps client files safe"];
    expect(words.settle(seen, ["Confidential"], ["Confidential client files"])).toEqual([
      { text: "Confidential client files", typed: true },
      { text: "Zentre", typed: false },
      { text: "Zentre keeps client files safe", typed: false },
    ]);
  });

  it("splits a marked sentence's translation around its tags, in order, or not at all", () => {
    expect(words.pieces("<a>Schneller</a> liefern, <b>heute</b>", 2)).toEqual({
      gaps: ["", " liefern, ", ""],
      inner: ["Schneller", "heute"],
    });
    expect(words.pieces("<b>heute</b> <a>Schneller</a>", 2)).toBeNull();
    expect(words.pieces("Schneller liefern", 1)).toBeNull();
  });

  it("takes a typing cursor off the end, to put back", () => {
    expect(words.cursor("Ship fa|")).toEqual({ text: "Ship fa", cursor: "|" });
    expect(words.cursor("|")).toEqual({ text: "|", cursor: "" });
  });
});

describe("screen words outside the page", () => {
  it("reads what was stored, old and new", () => {
    expect(readScreenWords(["Hi", { text: "Go", typed: true }, 3])).toEqual([
      { text: "Hi", typed: false },
      { text: "Go", typed: true },
    ]);
    expect(readScreenWords(null)).toBeNull();
  });

  it("counts what a viewer reads, not the tags", () => {
    expect(screenWordLength("Ship <a>faster</a>")).toBe(11);
  });

  it("accepts a translation only with every number and tag", () => {
    expect(keepsScreenMarks("Ship <a>faster</a> by {1}", "<a>Schneller</a> liefern bis {1}")).toBe(true);
    expect(keepsScreenMarks("Ship <a>faster</a> by {1}", "Schneller liefern bis {1}")).toBe(false);
    expect(keepsScreenMarks("{1} sent", "verschickt")).toBe(false);
  });
});
