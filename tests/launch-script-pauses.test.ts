import { describe, expect, it } from "vitest";
import { inlinePauseSeconds, launchSourceLines, narrationWordCount, speechMarkup } from "@veyso/core";

/**
 * A launch film's script takes `[1s]` pauses, as a product demo's does: the
 * voice holds them, the budget counts the time they take, and nothing that
 * shows words to a viewer ever sees one.
 */
describe("pauses in a launch film's script", () => {
  const script = "Meet dashrendr. [1s] Build it yourself, [0.5s] and your team becomes a BI vendor.";

  it("are held by the voice", () => {
    expect(speechMarkup(script)).toBe(
      'Meet dashrendr. <break time="1s" /> Build it yourself, <break time="0.5s" /> and your team becomes a BI vendor.',
    );
  });

  it("add up, each capped at three seconds", () => {
    expect(inlinePauseSeconds(script)).toBe(1.5);
    expect(inlinePauseSeconds("Wait [9s] for it.")).toBe(3);
    expect(inlinePauseSeconds("No pause here.")).toBe(0);
  });

  it("are not words, but spend the words their seconds would hold", () => {
    expect(narrationWordCount("Meet dashrendr. Build it.")).toBe(4);
    // Four words, and one second at 2.4 words a second rounds up to three.
    expect(narrationWordCount("Meet dashrendr. [1s] Build it.", 2.4)).toBe(7);
    expect(narrationWordCount("[1s]", 2.1)).toBe(3);
  });

  it("never reach the subtitles or a translation, and keep the sentence breaks", () => {
    const lines = launchSourceLines("Meet dashrendr [1s]\nBuild it yourself. [2s] Hours, not weeks.", 10);
    expect(lines.map((line) => line.english)).toEqual(["Meet dashrendr", "Build it yourself.", "Hours, not weeks."]);
  });
});
