import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingWork } from "@veyso/database";
import {
  createWorkerWaker,
  machinesToStart,
  machinesWanted,
  workerWakerFromEnv,
  type FlyMachine,
} from "../apps/api/src/worker-wake.js";

describe("how many worker machines the waiting work needs", () => {
  const wanted = (claimable: number, sweepNeeded = false, concurrency = 1, max = 2, running = 0) =>
    machinesWanted({ claimable, running, sweepNeeded, concurrency, max });

  it("needs none when nothing waits", () => {
    expect(wanted(0)).toBe(0);
  });

  it("needs one for a sweep alone", () => {
    expect(wanted(0, true)).toBe(1);
  });

  it("needs a machine per job a machine can take, up to the cap", () => {
    expect(wanted(1)).toBe(1);
    expect(wanted(2)).toBe(2);
    expect(wanted(5)).toBe(2);
  });

  // One machine busy rendering is not free for the next job: the second
  // machine has to wake for it, as the second always-on machine used to take it.
  it("counts jobs already running, so a busy machine is not taken for free", () => {
    expect(wanted(1, false, 1, 2, 1)).toBe(2);
    expect(wanted(0, false, 1, 2, 1)).toBe(1);
  });

  it("packs jobs onto machines that take several", () => {
    expect(wanted(3, false, 2)).toBe(2);
    expect(wanted(1, true, 2)).toBe(1);
  });
});

describe("which machines to start", () => {
  const machine = (id: string, state: string): FlyMachine => ({ id, state });

  it("counts machines starting or started as already awake", () => {
    expect(machinesToStart([machine("a", "started"), machine("b", "stopped")], 1)).toEqual([]);
    expect(machinesToStart([machine("a", "starting"), machine("b", "stopped")], 1)).toEqual([]);
  });

  it("starts stopped and suspended machines, lowest id first", () => {
    expect(machinesToStart([machine("z", "stopped"), machine("b", "suspended")], 1)).toEqual(["b"]);
    expect(machinesToStart([machine("z", "stopped"), machine("b", "stopped")], 2)).toEqual(["b", "z"]);
  });

  it("leaves a machine that is stopping, or in any other state, for the next pass", () => {
    const states = ["stopping", "created", "replacing", "destroyed"];
    expect(
      machinesToStart(
        states.map((state, i) => machine(String(i), state)),
        2,
      ),
    ).toEqual([]);
  });
});

/** A stand-in for the Fly Machines API, recording what was asked of it. */
function fakeFly(machines: FlyMachine[], options: { listStatus?: number; hang?: boolean } = {}) {
  const calls: Array<{ method: string; url: string; authorization: string }> = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ method: init?.method ?? "GET", url: String(url), authorization: headers.get("authorization") ?? "" });
    if (options.hang) {
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      );
    }
    if ((init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify(machines), { status: options.listStatus ?? 200 });
    }
    return new Response("{}", { status: 200 });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

function harness(
  machines: FlyMachine[],
  work: Partial<PendingWork> | (() => Promise<PendingWork>),
  options: { token?: string; listStatus?: number; hang?: boolean } = {},
) {
  const fly = fakeFly(machines, options);
  const lines: string[] = [];
  const pending =
    typeof work === "function" ? work : async () => ({ claimable: 0, running: 0, deadJobs: false, ...work });
  const waker = createWorkerWaker({
    app: "veyso-worker",
    token: options.token ?? "secret123",
    concurrency: 1,
    max: 2,
    fetch: fly.fetch,
    pending,
    log: { info: (line) => lines.push(line), warn: (line) => lines.push(line) },
    timeoutMs: 20,
  });
  return { waker, calls: fly.calls, lines };
}

describe("waking workers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks Fly nothing when nothing waits", async () => {
    const h = harness([{ id: "a", state: "stopped" }], {});
    expect(await h.waker.wake()).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("starts the lowest stopped machine for one waiting job", async () => {
    const h = harness(
      [
        { id: "m2", state: "stopped" },
        { id: "m1", state: "stopped" },
      ],
      { claimable: 1 },
    );
    expect(await h.waker.wake()).toBe(1);
    expect(h.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.machines.dev/v1/apps/veyso-worker/machines",
      "POST https://api.machines.dev/v1/apps/veyso-worker/machines/m1/start",
    ]);
  });

  it("wakes the second machine when the first is busy with another job", async () => {
    const h = harness(
      [
        { id: "m1", state: "started" },
        { id: "m2", state: "stopped" },
      ],
      { claimable: 1, running: 1 },
    );
    expect(await h.waker.wake()).toBe(1);
    expect(h.calls.at(-1)?.url).toMatch(/machines\/m2\/start$/);
  });

  it("only looks when a machine is already up for the work", async () => {
    const h = harness([{ id: "m1", state: "started" }], { claimable: 1 });
    expect(await h.waker.wake()).toBe(0);
    expect(h.calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("sends a token from fly tokens create as it is, and a bare one as a bearer", async () => {
    const flyV1 = harness([], { claimable: 1 }, { token: "FlyV1 fm2_abc" });
    await flyV1.waker.wake();
    expect(flyV1.calls[0]?.authorization).toBe("FlyV1 fm2_abc");

    const bare = harness([], { claimable: 1 }, { token: "secret123" });
    await bare.waker.wake();
    expect(bare.calls[0]?.authorization).toBe("Bearer secret123");
  });

  it("logs a refusal from Fly without the token, and carries on", async () => {
    const h = harness([], { claimable: 1 }, { token: "FlyV1 fm2_supersecret", listStatus: 500 });
    expect(await h.waker.wake()).toBe(0);
    expect(h.lines.some((line) => line.includes("500"))).toBe(true);
    expect(h.lines.join("\n")).not.toContain("supersecret");
  });

  it("gives up on Fly when it does not answer", async () => {
    const h = harness([], { claimable: 1 }, { hang: true });
    expect(await h.waker.wake()).toBe(0);
    expect(h.lines.some((line) => line.includes("could not wake"))).toBe(true);
  });

  it("carries on when the database cannot be asked", async () => {
    const h = harness([], async () => {
      throw new Error("database gone");
    });
    expect(await h.waker.wake()).toBe(0);
    expect(h.lines.some((line) => line.includes("database gone"))).toBe(true);
  });

  it("nudge returns at once, and a burst makes one pass", async () => {
    vi.useFakeTimers();
    let passes = 0;
    const h = harness([], async () => {
      passes += 1;
      return { claimable: 0, running: 0, deadJobs: false };
    });
    for (let i = 0; i < 5; i++) h.waker.nudge();
    expect(passes).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(passes).toBe(1);
  });

  it("one pass at a time: a wake during a pass runs once more after it, never alongside", async () => {
    let release: () => void = () => undefined;
    let running = 0;
    let most = 0;
    let passes = 0;
    const h = harness([], async () => {
      passes += 1;
      running += 1;
      most = Math.max(most, running);
      if (passes === 1) await new Promise<void>((resolve) => (release = resolve));
      running -= 1;
      return { claimable: 0, running: 0, deadJobs: false };
    });
    const first = h.waker.wake();
    void h.waker.wake();
    void h.waker.wake();
    release();
    await first;
    await vi.waitFor(() => expect(passes).toBe(2));
    expect(most).toBe(1);
  });
});

describe("waking from the environment", () => {
  it("is off without an app and a token", () => {
    expect(workerWakerFromEnv({})).toBeNull();
    expect(workerWakerFromEnv({ FLY_WORKER_APP: "veyso-worker" })).toBeNull();
    expect(workerWakerFromEnv({ FLY_WORKER_TOKEN: "x" })).toBeNull();
  });

  it("is on with both", () => {
    expect(workerWakerFromEnv({ FLY_WORKER_APP: "veyso-worker", FLY_WORKER_TOKEN: "x" })).not.toBeNull();
  });
});
