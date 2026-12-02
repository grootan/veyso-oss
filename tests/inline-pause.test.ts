import { describe, expect, it } from "vitest";
import { inlinePauseMarker, speechMarkup, spokenText } from "@veyso/core";

/**
 * Two kinds of silence, and they are not the same thing.
 *
 * A pause *between* lines is a gap the timeline leaves, so it costs nothing to
 * make: no words changed, every voice clip is reused. A pause *inside* a line
 * has to be spoken — it is part of the delivery, between two halves of one
 * sentence — so it lives in the text and the line is said again.
 */
describe("inlinePauseMarker", () => {
  it("writes something a person can read and retype", () => {
    expect(inlinePauseMarker(1.5)).toBe("[1.5s]");
    expect(inlinePauseMarker(2)).toBe("[2s]");
  });

  it("clamps to what a voice provider will actually honour", () => {
    expect(inlinePauseMarker(99)).toBe("[3s]");
    expect(inlinePauseMarker(-1)).toBe("[0.1s]");
  });
});

describe("spokenText", () => {
  const script = "Open the panel. [1.5s] Then pick Discord.";

  it("takes the markers back out, because nobody reads them aloud", () => {
    expect(spokenText(script)).toBe("Open the panel. Then pick Discord.");
  });

  it("leaves a line with no markers exactly as it is", () => {
    expect(spokenText("Just words.")).toBe("Just words.");
  });

  it("does not leave a double space where a marker was", () => {
    expect(spokenText("One. [2s] Two.")).not.toMatch(/ {2}/);
    expect(spokenText("One.[2s]Two.")).toBe("One. Two.");
  });

  it("ignores something that only looks like a marker", () => {
    expect(spokenText("Costs [2s] and [see the docs] apply.")).toBe("Costs and [see the docs] apply.");
  });
});

describe("speechMarkup", () => {
  it("turns a marker into a break the provider understands", () => {
    expect(speechMarkup("Open it. [1.5s] Then pick.")).toBe('Open it. <break time="1.5s" /> Then pick.');
  });

  it("leaves a line with no markers untouched, so nothing is sent markup it did not ask for", () => {
    expect(speechMarkup("Just words.")).toBe("Just words.");
  });

  it("clamps a marker someone typed by hand", () => {
    expect(speechMarkup("Wait [30s] here.")).toBe('Wait <break time="3s" /> here.');
  });

  it("does not let a script smuggle its own markup through", () => {
    // The text reaches a provider verbatim. A line that already contains angle
    // brackets must not become instructions to the voice model.
    expect(speechMarkup('Say <break time="10s" /> now.')).not.toContain("10s");
  });
});
