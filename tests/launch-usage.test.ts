import { describe, expect, it, vi } from "vitest";
import { launchTemplates, type LaunchLogo, type LaunchPromptInput } from "@veyso/core";
import { LAUNCH_PAGE_MODEL, writeLaunchBriefWith, writeLaunchNarrationWith } from "@veyso/providers";

/**
 * What a launch video's model calls cost, handed back to whoever is paying.
 *
 * The launch job wrote nothing to the usage ledger, so every launch card read
 * "—" for spend however many calls it made. The tokens were in every response;
 * they were simply dropped. These pin that each call reports them.
 */

const LOGO: LaunchLogo = { kind: "image", dataUri: "data:image/png;base64,AAAA" };
const input: LaunchPromptInput = {
  product: { name: "Acme", url: "acme.test", description: "turns invoices into paid invoices" },
  template: launchTemplates[0],
  logo: LOGO,
  fonts: [],
};

/** A client whose only call answers with `text` and the given token counts. */
const answering = (text: string, inputTokens: number, outputTokens: number) =>
  ({
    messages: {
      stream: () => ({
        finalMessage: async () => ({
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        }),
      }),
    },
  }) as unknown as Parameters<typeof writeLaunchNarrationWith>[0];

describe("launch model calls report what they cost", () => {
  it("reports the narration's tokens", async () => {
    const onUsage = vi.fn();
    const script = "Acme turns every invoice you send into one that gets paid, without a single reminder from you.";

    await writeLaunchNarrationWith(
      answering(JSON.stringify({ sections: [script, "b.", "c.", "d.", "e.", "f."] }), 1200, 80),
      {
        ...input,
        seconds: 30,
        modelId: "eleven_multilingual_v2",
        onUsage,
      },
    );

    expect(onUsage).toHaveBeenCalledWith({ model: LAUNCH_PAGE_MODEL, inputTokens: 1200, outputTokens: 80 });
  });

  it("reports the fallback brief's tokens", async () => {
    const onUsage = vi.fn();
    const brief = {
      product: { name: "Acme", tagline: "Invoices that get paid.", url: "acme.test" },
      hook: [{ text: "Still chasing invoices", accent: "chasing" }],
      problem: [{ text: "a" }, { text: "b" }, { text: "c" }],
      turn: { text: "Send once." },
      steps: [
        { label: "Send", caption: "one" },
        { label: "Track", caption: "two" },
        { label: "Paid", caption: "three" },
      ],
      proof: [{ label: "one" }, { stat: "3 days", label: "two" }, { label: "three" }],
      close: "Get paid.",
    };

    await writeLaunchBriefWith(answering(JSON.stringify(brief), 3000, 400), { ...input, onUsage });

    expect(onUsage).toHaveBeenCalledWith({ model: LAUNCH_PAGE_MODEL, inputTokens: 3000, outputTokens: 400 });
  });

  it("still reports the tokens of a call whose answer is then rejected", async () => {
    // A refused or malformed answer was still billed.
    const onUsage = vi.fn();
    await expect(
      writeLaunchNarrationWith(answering("not json", 900, 12), {
        ...input,
        seconds: 30,
        modelId: "eleven_multilingual_v2",
        onUsage,
      }),
    ).rejects.toThrow();
    expect(onUsage).toHaveBeenCalledWith({ model: LAUNCH_PAGE_MODEL, inputTokens: 900, outputTokens: 12 });
  });
});
