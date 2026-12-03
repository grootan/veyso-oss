import { describe, expect, it } from "vitest";
import { cardContent, cardLabel, fillCardWords } from "@veyso/core";

/**
 * The title card, written from the recording rather than from the filename.
 *
 * The script pass already returns `cards.headTitle` — it has read the
 * transcript and the visual analysis, so it knows what the video is about far
 * better than a filename does. It was never reaching the card.
 *
 * The head is created as `defaultHead(project.name)`, which puts the project's
 * name — "recording 1789044643206" off an upload — into the card as text.
 * `fillCardWords` then declines, because its rule is never to overwrite words
 * somebody wrote. Nobody wrote those; the uploader's filename did.
 */
const words = { title: "How to use Notion Todos", subtitle: "in under a minute" };

describe("the head card's words", () => {
  it("fills a card nobody has written on", () => {
    const filled = fillCardWords(cardContent(""), words);
    expect(cardLabel(filled)).toBe("How to use Notion Todos");
  });

  it("never overwrites a title somebody chose", () => {
    const mine = cardContent("Our Q3 launch");
    expect(cardLabel(fillCardWords(mine, words))).toBe("Our Q3 launch");
  });

  it("treats a card still showing the filename as unwritten", () => {
    // The case that was broken. A card whose only text is the project's own
    // name has not been written by anyone — it is the placeholder the first
    // build put there, and the generated title should replace it.
    const placeholder = cardContent("recording 1789044643206");
    const filled = fillCardWords(placeholder, words, { placeholder: "recording 1789044643206" });
    expect(cardLabel(filled)).toBe("How to use Notion Todos");
  });

  it("is not fooled by a title that merely contains the filename", () => {
    const deliberate = cardContent("recording 1789044643206 — final cut");
    const filled = fillCardWords(deliberate, words, { placeholder: "recording 1789044643206" });
    expect(cardLabel(filled)).toBe("recording 1789044643206 — final cut");
  });

  it("ignores case and spacing when recognising the placeholder", () => {
    const placeholder = cardContent("  Recording 1789044643206 ");
    const filled = fillCardWords(placeholder, words, { placeholder: "recording 1789044643206" });
    expect(cardLabel(filled)).toBe("How to use Notion Todos");
  });

  it("leaves the placeholder alone when there is nothing to replace it with", () => {
    // No script yet: the filename is a worse title than the AI's, but a better
    // one than nothing at all.
    const placeholder = cardContent("recording 1789044643206");
    const filled = fillCardWords(placeholder, {}, { placeholder: "recording 1789044643206" });
    expect(cardLabel(filled)).toBe("recording 1789044643206");
  });
});
