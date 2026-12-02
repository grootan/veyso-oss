import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret, maskSecret, resetSettingsKeyCache } from "@veyso/database";
import { resolveConfiguredPath } from "@veyso/media";

/**
 * These protect a specific promise: that a provider key put into the database
 * cannot be read out of a dump of it. A regression here is silent — everything
 * keeps working, the column just holds the key in the clear.
 */
beforeEach(() => {
  vi.stubEnv("SETTINGS_SECRET", "test-passphrase-for-unit-tests");
  resetSettingsKeyCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetSettingsKeyCache();
});

describe("encryptSecret", () => {
  it("round-trips a value", () => {
    expect(decryptSecret(encryptSecret("sk-abc123"))).toBe("sk-abc123");
  });

  it("never leaves the plaintext in the ciphertext", () => {
    expect(encryptSecret("sk-super-secret")).not.toContain("sk-super-secret");
  });

  it("produces different ciphertext each time, so equal keys are not detectable", () => {
    expect(encryptSecret("same")).not.toBe(encryptSecret("same"));
  });

  it("round-trips values that are empty, unicode or long", () => {
    for (const value of ["", "🔑 ключ", "x".repeat(4000)]) {
      expect(decryptSecret(encryptSecret(value))).toBe(value);
    }
  });
});

describe("decryptSecret", () => {
  it("returns null rather than throwing on nothing", () => {
    expect(decryptSecret(null)).toBeNull();
    expect(decryptSecret(undefined)).toBeNull();
    expect(decryptSecret("")).toBeNull();
  });

  it("returns null for a value that is not in this format", () => {
    expect(decryptSecret("sk-a-plain-key-written-before-encryption")).toBeNull();
  });

  it("detects tampering rather than returning altered plaintext", () => {
    const encrypted = encryptSecret("sk-original");
    const [version, iv, tag, payload] = encrypted.split(":");
    const flipped = `${payload.slice(0, -4)}AAAA`;
    expect(decryptSecret([version, iv, tag, flipped].join(":"))).toBeNull();
  });

  it("returns null when the key has changed, instead of crashing", () => {
    const encrypted = encryptSecret("sk-original");
    vi.stubEnv("SETTINGS_SECRET", "a-completely-different-passphrase");
    resetSettingsKeyCache();
    expect(decryptSecret(encrypted)).toBeNull();
  });
});

describe("maskSecret", () => {
  it("shows enough to recognise a key and not enough to use it", () => {
    expect(maskSecret("sk-proj-1234567890abcdef")).toBe("sk-…cdef");
  });

  it("hides short values entirely rather than revealing most of them", () => {
    expect(maskSecret("sk-abc123")).toBe("••••••••");
  });

  it("has nothing to say about a value that is not set", () => {
    expect(maskSecret(null)).toBeNull();
  });
});

describe("the key file location", () => {
  /**
   * The bug this guards against cost a set of saved keys.
   *
   * `LOCAL_STORAGE_PATH` defaults to a relative `./storage`. Resolving that
   * against `process.cwd()` gave the API (cwd `apps/api`) and the worker (cwd
   * `apps/worker`) different files, so each generated its own encryption key
   * and neither could read what the other had written — the settings page
   * silently showed every saved key as unset after a restart.
   */
  it("resolves to the same path from any working directory in the workspace", () => {
    const fromRoot = resolveConfiguredPath("./storage/.settings-key");
    const cwd = process.cwd();
    try {
      process.chdir("apps/api");
      expect(resolveConfiguredPath("./storage/.settings-key")).toBe(fromRoot);
      process.chdir(cwd);
      process.chdir("apps/worker");
      expect(resolveConfiguredPath("./storage/.settings-key")).toBe(fromRoot);
    } finally {
      process.chdir(cwd);
    }
  });

  it("leaves an absolute path alone, which is what the container images pass", () => {
    expect(resolveConfiguredPath("/data/storage/.settings-key")).toBe("/data/storage/.settings-key");
  });
});
