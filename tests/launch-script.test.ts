import { describe, expect, it } from "vitest";
import {
  buildLaunchNarrationPrompt,
  buildLaunchPagePrompt,
  launchJobPayloadSchema,
  launchJobResultSchema,
  launchNarrationSystemPrompt,
  launchTemplates,
  type LaunchPromptInput,
} from "@veyso/core";
import { failsTheProject } from "../apps/worker/src/failure.js";

/**
 * The voice-over a launch video reads, and what is kept of how it was made.
 *
 * Three things the page now depends on: the picture is told what the voice
 * says, an edited script travels on the job and is read as written, and the
 * prompts are recorded somewhere other than the payload the next run reads.
 */

const input = (narration?: string): LaunchPromptInput => ({
  product: { name: "Acme", url: "acme.test", description: "turns invoices into paid invoices" },
  template: launchTemplates[0],
  logo: { kind: "image", dataUri: "data:image/png;base64,AAAA" },
  fonts: [],
  narration,
});

describe("the picture follows the voice", () => {
  it("gives the page the voice-over when there is one", () => {
    const prompt = buildLaunchPagePrompt(input("Invoices pile up. Acme clears them."));
    expect(prompt).toContain("VOICE-OVER");
    expect(prompt).toContain("Invoices pile up. Acme clears them.");
    // Fenced, because it may be a script somebody typed.
    expect(prompt).toContain("--- BEGIN VOICE-OVER ---");
    expect(prompt).toContain("--- END VOICE-OVER ---");
  });

  it("says nothing about a voice when there is none", () => {
    // A silent film told to illustrate words nobody speaks would be built
    // around a soundtrack it does not have.
    for (const narration of [undefined, "", "   "]) {
      expect(buildLaunchPagePrompt(input(narration))).not.toContain("VOICE-OVER");
    }
  });

  it("writes the voice-over from the brief alone", () => {
    // The voice is written first; there is nothing for it to follow yet, and a
    // prompt that quoted a previous script would anchor the new one to it.
    const prompt = buildLaunchNarrationPrompt(input("an old script"), 98);
    expect(prompt).not.toContain("VOICE-OVER");
    expect(prompt).toContain("At most 98 words.");
    expect(launchNarrationSystemPrompt(98)).toContain("at most 98 words");
  });
});

describe("an edited script", () => {
  const brief = {
    website: "https://acme.test",
    name: "Acme",
    logo: { kind: "image", dataUri: "data:image/png;base64,AAAA" },
  };

  it("travels on the job", () => {
    const parsed = launchJobPayloadSchema.parse({ ...brief, script: "  Exactly these words.  " });
    expect(parsed.script).toBe("Exactly these words.");
  });

  it("is optional, and absent means one is written", () => {
    expect(launchJobPayloadSchema.parse(brief).script).toBeUndefined();
  });

  it("is refused when empty rather than read as silence", () => {
    expect(launchJobPayloadSchema.safeParse({ ...brief, script: "   " }).success).toBe(false);
  });
});

describe("what a run records", () => {
  it("reads a run from before anything was recorded", () => {
    // Old jobs have no result at all; the page must still load.
    const empty = launchJobResultSchema.parse({});
    expect(empty).toEqual({
      narration: null,
      silentBecause: null,
      direction: null,
      templateId: null,
      prompts: { narration: null, page: null, brief: null },
    });
  });

  it("keeps the script and every prompt that was sent", () => {
    const sent = { system: "s", user: "u" };
    const result = launchJobResultSchema.parse({
      narration: { script: "Hello.", edited: true, budget: 98, modelId: "eleven_v4" },
      prompts: { page: sent },
    });
    expect(result.narration?.edited).toBe(true);
    expect(result.prompts).toEqual({ narration: null, page: sent, brief: null });
  });
});

describe("whose failure is the project's", () => {
  it("does not let a preview job fail a project", () => {
    // The editor asked for a proxy of a launch video, which has no recording;
    // that job's failure marked a finished film "Failed".
    expect(failsTheProject("proxy")).toBe(false);
    expect(failsTheProject("thumbnail")).toBe(false);
  });

  it("still fails a project for the work that makes it", () => {
    for (const type of ["process", "script", "voice", "autocut", "launch", "render"] as const) {
      expect(failsTheProject(type), type).toBe(true);
    }
  });
});
