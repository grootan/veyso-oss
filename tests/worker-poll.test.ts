import { describe, expect, it, vi } from "vitest";
import { createPoller, type PollDeps } from "../apps/worker/src/poll.js";

/** A claim the test answers when it chooses, as a slow database would. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function poller(over: Partial<PollDeps<string>> = {}) {
  let clock = 0;
  const deps: PollDeps<string> = {
    concurrency: () => 2,
    claimJob: vi.fn(async () => null),
    runJob: vi.fn(async () => undefined),
    sweeping: () => false,
    idleExitMs: 1000,
    now: () => clock,
    onIdle: vi.fn(),
    ...over,
  };
  return { deps, poll: createPoller(deps), advance: (ms: number) => (clock += ms) };
}

describe("the worker's poll", () => {
  it("stops itself once idle for the full spell, and says so once", async () => {
    const p = poller();
    p.advance(1000);
    await p.poll.tick();
    await p.poll.tick();
    expect(p.deps.onIdle).toHaveBeenCalledTimes(1);
  });

  it("a claim still in progress keeps an idle check from stopping the worker", async () => {
    const slow = deferred<string | null>();
    let claims = 0;
    const p = poller({ claimJob: vi.fn(() => (++claims === 1 ? slow.promise : Promise.resolve(null))) });
    p.advance(1000);
    const first = p.poll.tick();
    await vi.waitFor(() => expect(p.deps.claimJob).toHaveBeenCalledTimes(1)); // still claiming
    await p.poll.tick(); // finds nothing
    expect(p.deps.onIdle).not.toHaveBeenCalled();
    slow.resolve("job-1");
    await first;
    expect(p.deps.runJob).toHaveBeenCalledWith("job-1");
  });

  it("counts a claim in progress as work in hand, so a shutdown waits for its job", async () => {
    const slow = deferred<string | null>();
    const p = poller({ claimJob: vi.fn(() => slow.promise) });
    const ticking = p.poll.tick();
    await vi.waitFor(() => expect(p.deps.claimJob).toHaveBeenCalledTimes(1));
    p.poll.stop();
    expect(p.poll.inFlight()).toBe(1);
    slow.resolve("job-1");
    await ticking;
    expect(p.deps.runJob).toHaveBeenCalledWith("job-1");
    expect(p.poll.inFlight()).toBe(0);
  });

  it("claims nothing once stopping", async () => {
    const p = poller();
    p.poll.stop();
    await p.poll.tick();
    expect(p.deps.claimJob).not.toHaveBeenCalled();
  });

  it("never claims more jobs at once than it may run", async () => {
    const slow = deferred<string | null>();
    const p = poller({ concurrency: () => 1, claimJob: vi.fn(() => slow.promise) });
    const first = p.poll.tick();
    await vi.waitFor(() => expect(p.deps.claimJob).toHaveBeenCalledTimes(1));
    await p.poll.tick();
    expect(p.deps.claimJob).toHaveBeenCalledTimes(1);
    slow.resolve(null);
    await first;
  });

  it("does not stop while a sweep is running", async () => {
    const p = poller({ sweeping: () => true });
    p.advance(5000);
    await p.poll.tick();
    expect(p.deps.onIdle).not.toHaveBeenCalled();
  });
});
