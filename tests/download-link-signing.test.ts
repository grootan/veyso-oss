import { describe, expect, it, vi } from "vitest";

// A secret of its own, so signing never touches the real key file.
vi.hoisted(() => {
  process.env.SETTINGS_SECRET = "download-link-test-secret";
});

const { ZIP_LINK_SECONDS, signZipLink, verifyZipLink } = await import("../apps/api/src/download-link.js");

const project = "11111111-1111-4111-8111-111111111111";
const version = "22222222-2222-4222-8222-222222222222";

function parts(url: string) {
  const parsed = new URL(url, "http://x");
  return {
    path: parsed.pathname,
    version: parsed.searchParams.get("version") ?? undefined,
    expires: parsed.searchParams.get("expires") ?? undefined,
    signature: parsed.searchParams.get("signature") ?? undefined,
  };
}

describe("a languages zip link", () => {
  const now = Date.UTC(2026, 9, 13, 12);

  it("is good for this project and version, for a few minutes", () => {
    const link = parts(signZipLink(project, version, now).url);
    expect(link.path).toBe(`/api/projects/${project}/languages/signed.zip`);
    expect(verifyZipLink(project, link.version, link.expires, link.signature, now)).toBe(true);
    expect(verifyZipLink(project, link.version, link.expires, link.signature, now + ZIP_LINK_SECONDS * 1000)).toBe(
      true,
    );
  });

  it("is refused once it has expired", () => {
    const link = parts(signZipLink(project, undefined, now).url);
    expect(verifyZipLink(project, undefined, link.expires, link.signature, now + (ZIP_LINK_SECONDS + 1) * 1000)).toBe(
      false,
    );
  });

  it("is refused for another project, another version, a later expiry or a changed signature", () => {
    const link = parts(signZipLink(project, version, now).url);
    expect(verifyZipLink("33333333-3333-4333-8333-333333333333", version, link.expires, link.signature, now)).toBe(
      false,
    );
    expect(verifyZipLink(project, undefined, link.expires, link.signature, now)).toBe(false);
    expect(verifyZipLink(project, version, String(Number(link.expires) + 3600), link.signature, now)).toBe(false);
    expect(verifyZipLink(project, version, link.expires, `${link.signature!.slice(0, -1)}A`, now)).toBe(false);
    expect(verifyZipLink(project, version, link.expires, undefined, now)).toBe(false);
    expect(verifyZipLink(project, version, "soon", link.signature, now)).toBe(false);
  });
});
