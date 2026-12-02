import { describe, expect, it, vi } from "vitest";
import { launchTemplates, launchWordBudget, type LaunchPromptInput } from "@veyso/core";
import { LAUNCH_PAGE_MODEL, writeLaunchRevisionWith } from "@veyso/providers";

const input: LaunchPromptInput = {
  product: { name: "Acme", url: "acme.test", description: "turns invoices into paid invoices" },
  template: launchTemplates[0],
  logo: { kind: "image", dataUri: "data:image/png;base64,AAAA" },
  fonts: [],
};
const ask = {
  ...input,
  seconds: 30,
  modelId: "eleven_multilingual_v2",
  currentScript: "Acme gets you paid.",
  message: "Make it darker",
  templateIds: launchTemplates.map((t) => t.id),
};

const answering = (text: string, stop = "end_turn") =>
  ({
    messages: {
      stream: () => ({
        finalMessage: async () => ({
          content: [{ type: "text", text }],
          stop_reason: stop,
          usage: { input_tokens: 900, output_tokens: 60 },
        }),
      }),
    },
  }) as unknown as Parameters<typeof writeLaunchRevisionWith>[0];

describe("revising a launch video from a chat message", () => {
  it("returns the script, the directions, the look and the reply", async () => {
    const onUsage = vi.fn();
    const answer = {
      sections: ["Acme gets you paid, on time."],
      direction: "Near-black ground.",
      templateId: null,
      reply: "I made it darker.",
    };
    const revision = await writeLaunchRevisionWith(answering(JSON.stringify(answer)), { ...ask, onUsage });
    const { sections, ...rest } = answer;
    expect(revision).toEqual({ ...rest, script: sections.join("\n\n") });
    expect(onUsage).toHaveBeenCalledWith({ model: LAUNCH_PAGE_MODEL, inputTokens: 900, outputTokens: 60 });
  });

  it("ignores a look it was not offered", async () => {
    const answer = { sections: ["Acme."], direction: "", templateId: "no-such-look", reply: "Done." };
    const revision = await writeLaunchRevisionWith(answering(JSON.stringify(answer)), ask);
    expect(revision.templateId).toBeNull();
  });

  it("reads an empty look as keeping the current one", async () => {
    const answer = { sections: ["Acme."], direction: "", templateId: "", reply: "Done." };
    const revision = await writeLaunchRevisionWith(answering(JSON.stringify(answer)), ask);
    expect(revision.templateId).toBeNull();
  });

  it("keeps the script within the word budget", async () => {
    const long = Array.from({ length: 400 }, () => "word").join(" ") + ".";
    const revision = await writeLaunchRevisionWith(
      answering(JSON.stringify({ sections: [long], direction: "", templateId: null, reply: "Done." })),
      ask,
    );
    expect(revision.script.trim()).not.toBe("");
    expect(revision.script.split(/\s+/).length).toBeLessThanOrEqual(launchWordBudget(30, "eleven_multilingual_v2"));
  });

  it("fails readably on a refusal or an answer that is not JSON, still reporting the tokens", async () => {
    const onUsage = vi.fn();
    await expect(writeLaunchRevisionWith(answering("not json"), { ...ask, onUsage })).rejects.toThrow(
      /could not be read/,
    );
    expect(onUsage).toHaveBeenCalled();
    await expect(writeLaunchRevisionWith(answering("{}", "refusal"), ask)).rejects.toThrow(/declined/);
  });
});
