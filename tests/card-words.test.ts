import { describe, expect, it } from "vitest";
import { cardContent, fillCardWords, generatedScriptSchema, newCardText } from "@veyso/core";

const card = (title = "", subtitle?: string) => cardContent(title, subtitle);

/**
 * A new project's HEAD card says whatever the file was called, because
 * `assemble.ts` builds it from `project.name`. The pass that writes the
 * narration has already watched the recording; asking it for a title at the
 * same time costs one sentence in a prompt already being sent.
 *
 * The rule these keep is that written text is a decision and a generated title
 * is only a starting point — so it fills, and it never overwrites.
 */
describe("fillCardWords", () => {
  it("writes into a card with nothing on it", () => {
    const filled = fillCardWords(card(), { title: "Connect Discord", subtitle: "A ninety-second walkthrough" });
    const words = filled.elements.filter((element) => element.kind === "text");
    expect(words.map((element) => (element.kind === "text" ? element.text : ""))).toEqual([
      "Connect Discord",
      "A ninety-second walkthrough",
    ]);
  });

  it("leaves a card someone has written alone", () => {
    const written = card("My own title");
    expect(fillCardWords(written, { title: "Something else" })).toEqual(written);
  });

  it("leaves a card alone when it has nothing to offer", () => {
    const empty = card();
    expect(fillCardWords(empty, {})).toEqual(empty);
    expect(fillCardWords(empty, { title: "   " })).toEqual(empty);
  });

  it("keeps the placement a dressed but wordless card already had", () => {
    // The real case: a preset has laid the card out and there is simply nothing
    // written in it yet. Filling the words must not undo the dressing.
    const dressed = {
      kind: "card" as const,
      elements: [{ ...newCardText("", "title"), anchor: "bottom-left" as const, align: "left" as const }],
    };
    const filled = fillCardWords(dressed, { title: "A title" });
    expect(filled.elements[0].anchor).toBe("bottom-left");
    expect(filled.elements[0].kind === "text" && filled.elements[0].align).toBe("left");
    expect(filled.elements[0].motion).toBeDefined();
  });

  it("writes a title without a subtitle rather than an empty second line", () => {
    const filled = fillCardWords(card(), { title: "Just this" });
    expect(filled.elements).toHaveLength(1);
  });
});

describe("what the script pass may return for the cards", () => {
  const scenes = [{ id: "s1", script: "Open the panel.", sourceStart: 0, sourceEnd: 4 }];

  it("accepts a script that offers card words", () => {
    const parsed = generatedScriptSchema.parse({
      scenes,
      cards: { headTitle: "Connect Discord", headSubtitle: "A walkthrough", endTitle: "That's it" },
    });
    expect(parsed.cards?.headTitle).toBe("Connect Discord");
  });

  it("accepts a script that offers none, because a recording may not deserve any", () => {
    expect(generatedScriptSchema.parse({ scenes }).cards).toBeUndefined();
  });
});
