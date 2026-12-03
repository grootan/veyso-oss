import { describe, expect, it } from "vitest";
import { firstFilmRetry, nextVersionNumber, versionsToRemove } from "@veyso/core";

const v = (number: number, status: "making" | "ready" | "failed" | "removed" = "ready") => ({
  id: `v${number}`,
  number,
  status,
});

describe("the next version number", () => {
  it("starts at 1", () => {
    expect(nextVersionNumber([])).toBe(1);
  });

  it("never reuses a number, even after removals and failures", () => {
    expect(nextVersionNumber([v(1, "removed"), v(2, "failed"), v(3)])).toBe(4);
  });
});

describe("which versions are removed", () => {
  it("removes nothing at five ready versions", () => {
    expect(versionsToRemove([v(1), v(2), v(3), v(4), v(5)])).toEqual([]);
  });

  it("removes the oldest when a sixth is ready", () => {
    expect(versionsToRemove([v(1), v(2), v(3), v(4), v(5), v(6)])).toEqual(["v1"]);
  });

  it("never removes one of the newest five, whatever else is there", () => {
    const removed = versionsToRemove([v(1), v(2), v(3, "failed"), v(4), v(5), v(6), v(7), v(8, "making")]);
    expect(removed).toEqual(["v1"]);
  });

  it("ignores versions already removed or failed", () => {
    expect(versionsToRemove([v(1, "removed"), v(2, "failed"), v(3), v(4), v(5), v(6), v(7)])).toEqual([]);
  });
});

describe("trying a failed first film again", () => {
  it("is offered from the newest failed version while nothing was ever made", () => {
    expect(firstFilmRetry([v(1, "failed"), v(2, "failed")])?.id).toBe("v2");
  });

  it("is not offered while a try is being made", () => {
    expect(firstFilmRetry([v(1, "failed"), v(2, "making")])).toBeNull();
  });

  it("is not offered once any version was made, even if pruned since", () => {
    expect(firstFilmRetry([v(1, "removed"), v(2, "failed")])).toBeNull();
    expect(firstFilmRetry([v(1), v(2, "failed")])).toBeNull();
  });

  it("is not offered with no versions at all", () => {
    expect(firstFilmRetry([])).toBeNull();
  });
});
