import { describe, expect, it, vi } from "vitest";

// A secret of its own, so signing never touches the real key file.
vi.hoisted(() => {
  process.env.SETTINGS_SECRET = "share-token-test-secret";
});

const { signLeadToken, verifyLeadToken } = await import("../apps/api/src/share-token.js");

describe("the lead token", () => {
  it("verifies for its own slug and gives the lead back", () => {
    const token = signLeadToken("k7Qm2xPa9c", "lead-1");
    expect(token.startsWith("lead-1.")).toBe(true);
    expect(verifyLeadToken("k7Qm2xPa9c", token)).toBe("lead-1");
  });
  it("is refused for another slug, tampered, or missing", () => {
    const token = signLeadToken("k7Qm2xPa9c", "lead-1");
    expect(verifyLeadToken("Z7Qm2xPa9c", token)).toBeNull();
    expect(verifyLeadToken("k7Qm2xPa9c", token.replace("lead-1", "lead-2"))).toBeNull();
    expect(verifyLeadToken("k7Qm2xPa9c", `${token}x`)).toBeNull();
    expect(verifyLeadToken("k7Qm2xPa9c", "")).toBeNull();
    expect(verifyLeadToken("k7Qm2xPa9c", undefined)).toBeNull();
  });
});
