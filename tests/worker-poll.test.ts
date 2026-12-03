import { describe, expect, it, vi } from "vitest";
import { createPoller, type PollDeps } from "../apps/worker/src/poll.js";

/** A claim the test answers when it chooses, as a slow database would. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function poller(over: Partial<PollDeps<string>> = {}) {
  const deps: PollDeps<string> = {
    concurrency: () => 2,
    claimJob: vi.fn(async () => null),
    runJob: vi.fn(async () => undefined),
    ...over,
  };
  return { deps, poll: createPoller(deps) };
}

describe("the worker's poll", () => {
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
});
