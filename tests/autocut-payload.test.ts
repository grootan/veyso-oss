import { describe, expect, it } from "vitest";
import { readAutoCutPayload } from "../apps/worker/src/cut-source.js";

describe("readAutoCutPayload", () => {
  it("realigns the script by default, as the Auto-cut button always has", () => {
    expect(readAutoCutPayload({ enabled: true })).toEqual({ enabled: true, realign: true });
  });

  it("carries a voice switch without rewriting the script", () => {
    expect(readAutoCutPayload({ enabled: true, voiceOn: true, realign: false })).toEqual({
      enabled: true,
      voiceOn: true,
      realign: false,
    });
  });

  it("ignores junk rather than trusting it", () => {
    expect(readAutoCutPayload({ enabled: "yes", voiceOn: 1 })).toEqual({ realign: true });
    expect(readAutoCutPayload(null)).toEqual({ realign: true });
  });
});
