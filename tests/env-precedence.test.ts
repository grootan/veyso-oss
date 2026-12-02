import { describe, expect, it } from "vitest";
import { encryptSecret, mergeProviderSettings } from "@veyso/database";

/**
 * Where configuration comes from.
 *
 * Keys and models used to be set on the settings page, so a saved value beat
 * the environment — otherwise a stale variable in some shell could quietly
 * ignore a key somebody had just typed in.
 *
 * That page is gone. Configuration is the environment now, and the ordering has
 * to follow: a key in `.env` that is silently overruled by a row in a database
 * nobody can reach any more is worse than either arrangement on its own.
 *
 * Stored values still apply where the environment is silent, so a deployment
 * that upgrades without touching its `.env` keeps working.
 */
// Keys are stored encrypted, so the fixture encrypts them. A plaintext string
// here would read back as nothing and the fallback would look broken when it
// was the fixture that was wrong.
const stored = {
  openaiApiKey: encryptSecret("stored-openai"),
  anthropicApiKey: encryptSecret("stored-anthropic"),
  anthropicModel: "stored-model",
  elevenLabsVoiceId: "stored-voice",
  providerMode: "openrouter" as const,
};

describe("environment against stored settings", () => {
  it("takes the environment when both are set", () => {
    const merged = mergeProviderSettings(stored, null, { ANTHROPIC_API_KEY: "env-anthropic" });
    expect(merged.anthropicApiKey).toBe("env-anthropic");
  });

  it("falls back to what is stored when the environment is silent", () => {
    // An upgrade that has not moved its keys into .env yet still runs.
    const merged = mergeProviderSettings(stored, null, {});
    expect(merged.anthropicApiKey).toBe("stored-anthropic");
    expect(merged.openaiApiKey).toBe("stored-openai");
  });

  it("treats an empty variable as unset rather than as a deliberate blank", () => {
    // `ANTHROPIC_API_KEY=` in a file is somebody who has not filled it in, not
    // somebody asking for no key at all.
    const merged = mergeProviderSettings(stored, null, { ANTHROPIC_API_KEY: "   " });
    expect(merged.anthropicApiKey).toBe("stored-anthropic");
  });

  it("lets the environment choose the provider mode", () => {
    // Nothing else can any more: the switch was on the settings page.
    expect(mergeProviderSettings(stored, null, {}).providerMode).toBe("openrouter");
    expect(mergeProviderSettings(stored, null, { PROVIDER_MODE: "individual" }).providerMode).toBe("individual");
    expect(mergeProviderSettings(null, null, { PROVIDER_MODE: "openrouter" }).providerMode).toBe("openrouter");
  });

  it("puts SCRIPT_MODEL above everything, including a project's own", () => {
    // One answer for the deployment, which is what removing the picker meant.
    const merged = mergeProviderSettings(stored, { scriptModel: "project-model" }, { SCRIPT_MODEL: "env-model" });
    expect(merged.scriptModel).toBe("env-model");
  });

  it("still honours a project override left behind by the old picker", () => {
    // Lowest precedence, so an existing project keeps rendering as it did until
    // the deployment says otherwise.
    const merged = mergeProviderSettings(stored, { scriptModel: "project-model" }, {});
    expect(merged.scriptModel).toBe("project-model");
  });

  it("reads GOOGLE_API_KEY as an alias for the Gemini key", () => {
    expect(mergeProviderSettings(null, null, { GOOGLE_API_KEY: "g" }).geminiApiKey).toBe("g");
  });
});
