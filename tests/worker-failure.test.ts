import { describe, expect, it } from "vitest";
import { failedForGood } from "../apps/worker/src/failure.js";

describe("a failure that is final", () => {
  const job = (attemptCount: number) => ({ attemptCount, maxAttempts: 3 });

  it("is not final while a retry is still to come", () => {
    expect(failedForGood(job(1), true)).toBe(false);
    expect(failedForGood(job(2), true)).toBe(false);
  });

  it("is final once the last attempt has failed", () => {
    expect(failedForGood(job(3), true)).toBe(true);
  });

  it("is final at once when retrying would fail the same way", () => {
    expect(failedForGood(job(1), false)).toBe(true);
  });
});
