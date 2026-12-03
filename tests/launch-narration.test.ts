import { describe, expect, it } from "vitest";
import {
  defaultNarrationModel,
  launchNarrationSchema,
  launchWordBudget,
  narrationPace,
  narrationWordCount,
  launchTemplates,
} from "@veyso/core";
import { writeLaunchNarrationWith } from "@veyso/providers";

/**
 * Fitting a voice to a picture that cannot move.
 *
 * An ordinary project re-measures each scene after it is spoken and adjusts
 * the cut. A launch video cannot: the picture is a fixed-length page a model
 * wrote, so narration that runs long runs past the end of the film. The budget
 * is the only thing standing between those two facts.
 */

describe("how fast a model reads", () => {
  it("knows the models differ, because they measurably do", () => {
    // The same fourteen-word line: 4.96s on multilingual v2, 5.72s on v3,
    // 6.43s on v4 — a thirty per cent spread. A script sized for one overruns
    // on another.
    expect(narrationPace("eleven_v4")).toBeLessThan(narrationPace("eleven_v3"));
    expect(narrationPace("eleven_v3")).toBeLessThan(narrationPace("eleven_multilingual_v2"));
  });

  it("assumes a model it does not know is a slow one", () => {
    // Over-running is the failure that is heard. Coming in short leaves a beat
    // of silence before the close, which is how films end anyway.
    expect(narrationPace("something_new")).toBeLessThanOrEqual(narrationPace("eleven_v4"));
  });

  it("defaults to the model that exists", () => {
    // `eleven_multilingual_v3` and `eleven_multilingual_v4` return
    // model_not_found; `eleven_v3` and `eleven_v4` do not. Guessing the
    // pattern from the v2 name gets it wrong, so the default is pinned to one
    // that was actually called.
    expect(defaultNarrationModel).toBe("eleven_v4");
  });
});

describe("the word budget", () => {
  it("leaves the close something to land in", () => {
    // Nine tenths. A voice that starts on the first frame and stops on the
    // last is relentless, and the close is the one moment worth not talking
    // over.
    const budget = launchWordBudget(52, "eleven_v4");
    expect(budget).toBeLessThan(52 * narrationPace("eleven_v4"));
  });

  it("gives a slower voice fewer words for the same film", () => {
    expect(launchWordBudget(52, "eleven_v4")).toBeLessThan(launchWordBudget(52, "eleven_multilingual_v2"));
  });

  it("scales with the film, including the short ones", () => {
    expect(launchWordBudget(16, "eleven_v4")).toBeLessThan(launchWordBudget(52, "eleven_v4"));
    // A sixteen-second teaser still gets enough words to say something.
    expect(launchWordBudget(16, "eleven_v4")).toBeGreaterThanOrEqual(12);
  });

  it("never returns nothing, however short the film", () => {
    for (const seconds of [1, 5, 10]) expect(launchWordBudget(seconds, "eleven_v4")).toBeGreaterThanOrEqual(12);
  });
});

describe("what the model may hand back", () => {
  it("counts words the way the budget does", () => {
    expect(narrationWordCount("  Record it   rough.  Veyso finishes it. ")).toBe(6);
    expect(narrationWordCount("")).toBe(0);
  });

  it("takes plain prose", () => {
    expect(
      launchNarrationSchema.safeParse({
        sections: [
          "Record it rough.",
          "Edits take days.",
          "Meet Veyso.",
          "Record. Cut. Ship.",
          "Hours, not days.",
          "veyso.io",
        ],
      }).success,
    ).toBe(true);
  });

  it("takes a draft that is not six parts", () => {
    expect(
      launchNarrationSchema.safeParse({
        sections: ["Record it rough.", "Edits take days.", "Meet Veyso.", "Record. Cut. Ship.", "veyso.io"],
      }).success,
    ).toBe(true);
  });

  it("refuses something too short to be a read", () => {
    expect(launchNarrationSchema.safeParse({ sections: ["", "", "", "", "", ""] }).success).toBe(false);
    expect(launchNarrationSchema.safeParse({ sections: ["Hi.", "", "", "", "", ""] }).success).toBe(false);
  });
});

describe("a draft that is not six parts", () => {
  const answering = (text: string) =>
    ({
      messages: {
        stream: () => ({
          finalMessage: async () => ({
            content: [{ type: "text", text }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        }),
      },
    }) as unknown as Parameters<typeof writeLaunchNarrationWith>[0];

  it("is still voiced, rather than leaving the film silent", async () => {
    const five = ["Record it rough.", "Edits take days.", "Meet Veyso.", "Record. Cut. Ship.", "veyso.io"];
    const { script } = await writeLaunchNarrationWith(answering(JSON.stringify({ sections: [...five, ""] })), {
      product: { name: "Veyso", url: "veyso.io", description: "edits product videos" },
      template: launchTemplates[0],
      logo: { kind: "image", dataUri: "data:image/png;base64,AAAA" },
      fonts: [],
      seconds: 50,
      modelId: "eleven_v4",
    });
    expect(script).toBe(five.join("\n\n"));
  });
});
