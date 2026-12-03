import { describe, expect, it, vi } from "vitest";

/**
 * A key file that is not hex reads as a short key — even an empty one — and
 * a link signed with it could be forged. Signing and checking both refuse.
 */
const key = vi.hoisted(() => ({ value: Buffer.alloc(0) }));
vi.mock("@veyso/database", () => ({ settingsKey: () => key.value }));

const { SigningKeyError, signZipLink, verifyZipLink } = await import("../apps/api/src/download-link.js");

const project = "11111111-1111-4111-8111-111111111111";

describe("a languages zip link with an unusable settings key", () => {
  it("is never signed or accepted with a key that is not 32 bytes: a 500, not a link", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const bytes of [0, 16, 31, 33]) {
      key.value = Buffer.alloc(bytes, 7);
      expect(() => signZipLink(project, undefined)).toThrow(SigningKeyError);
      expect(() => verifyZipLink(project, undefined, "9999999999", "anything")).toThrow(SigningKeyError);
      try {
        signZipLink(project, undefined);
      } catch (error) {
        expect((error as InstanceType<typeof SigningKeyError>).statusCode).toBe(500);
      }
    }
  });

  it("signs and checks with a 32-byte key", () => {
    key.value = Buffer.alloc(32, 7);
    const link = new URL(signZipLink(project, undefined).url, "http://x");
    expect(
      verifyZipLink(project, undefined, link.searchParams.get("expires")!, link.searchParams.get("signature")!),
    ).toBe(true);
  });
});
