import { describe, expect, it } from "vitest";
import {
  buildLaunchNarrationPrompt,
  buildLaunchPagePrompt,
  buildLaunchRevisionPrompt,
  launchJobPayloadSchema,
  launchJobResultSchema,
  launchRevisionSystemPrompt,
  launchTemplates,
  type LaunchPromptInput,
} from "@veyso/core";

const input: LaunchPromptInput = {
  product: { name: "Acme", url: "acme.test", description: "turns invoices into paid invoices" },
  template: launchTemplates[0],
  logo: { kind: "image", dataUri: "data:image/png;base64,AAAA" },
  fonts: [],
};

describe("requested changes in the page prompt", () => {
  it("carries the customer's requested changes, marked as material", () => {
    const prompt = buildLaunchPagePrompt({ ...input, direction: "Near-black ground, slower middle." });
    expect(prompt).toContain("REQUESTED CHANGES");
    expect(prompt).toContain("Near-black ground, slower middle.");
  });

  it("adds no section when nothing was requested", () => {
    expect(buildLaunchPagePrompt(input)).not.toContain("REQUESTED CHANGES");
    expect(buildLaunchPagePrompt({ ...input, direction: "  " })).not.toContain("REQUESTED CHANGES");
  });
});

describe("the revision prompt", () => {
  it("gives the model the current script, the request and the word budget", () => {
    const user = buildLaunchRevisionPrompt(input, 120, "Acme gets you paid.", "Lead with EU hosting.");
    expect(user).toContain("Acme gets you paid.");
    expect(user).toContain("Lead with EU hosting.");
    expect(user).toContain("120");
  });

  it("names the looks it may switch to", () => {
    expect(launchRevisionSystemPrompt(120, ["kinetic", "neon"])).toMatch(/kinetic.*neon/s);
  });
});

describe("what a version job carries", () => {
  it("accepts a chat message and requested changes", () => {
    const parsed = launchJobPayloadSchema.parse({
      website: "https://acme.test",
      name: "Acme",
      logo: { kind: "image", dataUri: "data:image/png;base64,AAAA" },
      message: "Make it darker",
      direction: "Near-black ground.",
      baseScript: "Acme gets you paid.",
    });
    expect(parsed).toMatchObject({
      message: "Make it darker",
      direction: "Near-black ground.",
      baseScript: "Acme gets you paid.",
    });
  });
});

describe("versions are cumulative", () => {
  it("shows the revision call the current directions, only when there are some", () => {
    const withDirection = buildLaunchRevisionPrompt({ ...input, direction: "Near-black ground." }, 120, "s", "m");
    expect(withDirection).toContain("CURRENT DIRECTIONS");
    expect(withDirection).toContain("Near-black ground.");
    expect(withDirection).not.toContain("REQUESTED CHANGES");
    expect(buildLaunchRevisionPrompt(input, 120, "s", "m")).not.toContain("CURRENT DIRECTIONS");
  });

  it("keeps requested changes out of the narration prompt", () => {
    expect(buildLaunchNarrationPrompt({ ...input, direction: "Near-black ground." }, 120)).not.toContain(
      "REQUESTED CHANGES",
    );
  });

  it("accepts empty directions in the payload", () => {
    const parsed = launchJobPayloadSchema.parse({
      website: "https://acme.test",
      name: "Acme",
      logo: { kind: "image", dataUri: "data:image/png;base64,AAAA" },
      direction: "",
    });
    expect(parsed.direction).toBe("");
  });

  it("records the directions and look a film was made with", () => {
    expect(launchJobResultSchema.parse({})).toMatchObject({ direction: null, templateId: null });
  });
});
