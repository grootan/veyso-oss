import { describe, expect, it } from "vitest";
import { idleExitMsFrom, shouldExitIdle } from "../apps/worker/src/idle.js";

const FIVE_MINUTES = 300_000;

describe("when an idle worker stops itself", () => {
  const at = (idleFor: number, busy = 0, idleExitMs = FIVE_MINUTES) =>
    shouldExitIdle({ now: 1_000_000 + idleFor, lastBusyAt: 1_000_000, busy, idleExitMs });

  it("never stops when stopping is switched off", () => {
    expect(at(24 * 3600_000, 0, 0)).toBe(false);
  });

  it("keeps going until the full quiet spell has passed", () => {
    expect(at(FIVE_MINUTES - 1)).toBe(false);
    expect(at(FIVE_MINUTES)).toBe(true);
  });

  it("never stops with work in hand, however long since the last claim", () => {
    expect(at(FIVE_MINUTES * 10, 1)).toBe(false);
  });

  // The dead-job sweep emails owners; the worker passes it in as busy so a
  // stop never cuts an email off halfway.
  it("a running sweep keeps it up", () => {
    expect(at(FIVE_MINUTES * 2, 1)).toBe(false);
  });
});

describe("reading the idle setting", () => {
  it("is off unless set to a positive number", () => {
    expect(idleExitMsFrom({})).toBe(0);
    expect(idleExitMsFrom({ WORKER_IDLE_EXIT_MS: "0" })).toBe(0);
    expect(idleExitMsFrom({ WORKER_IDLE_EXIT_MS: "abc" })).toBe(0);
    expect(idleExitMsFrom({ WORKER_IDLE_EXIT_MS: "-5" })).toBe(0);
  });

  it("takes the value it is given", () => {
    expect(idleExitMsFrom({ WORKER_IDLE_EXIT_MS: "300000" })).toBe(300_000);
  });
});
