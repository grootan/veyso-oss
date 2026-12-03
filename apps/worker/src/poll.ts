import { shouldExitIdle } from "./idle.js";

export interface PollDeps<J> {
  concurrency(): number;
  claimJob(): Promise<J | null>;
  runJob(job: J): Promise<void>;
  /** Whether the dead-job sweep is running, which may be settling jobs. */
  sweeping(): boolean;
  idleExitMs: number;
  now(): number;
  /** Called once, when the worker has been idle long enough to stop. */
  onIdle(): void;
}

export interface Poller {
  /** One look for work. The interval does not wait for it, so ticks overlap. */
  tick(): Promise<void>;
  /** Jobs in hand, a claim still on its way included. */
  inFlight(): number;
  /** No new claims from here on; what is in hand finishes. */
  stop(): void;
}

/**
 * The worker's poll: claim a job, and stop when idle.
 *
 * A slot is taken before the claim, not after it. The interval fires every
 * 1.5 s whether or not the last tick has finished, so with a slow database one
 * tick can still be claiming while another finds nothing. Were the claim not
 * counted, that second tick would see nothing in hand and stop the worker, and
 * the job the first one was about to get, its attempt already counted, would
 * die with the process.
 */
export function createPoller<J>(deps: PollDeps<J>): Poller {
  let inFlight = 0;
  let stopping = false;
  // Boot counts as busy, so a fresh worker waits the full spell.
  let lastBusyAt = deps.now();

  const tick = async (): Promise<void> => {
    if (inFlight > 0) lastBusyAt = deps.now();
    if (stopping || inFlight >= deps.concurrency()) return;

    inFlight += 1;
    let job: J | null;
    try {
      job = await deps.claimJob();
    } catch (error) {
      inFlight -= 1;
      throw error;
    }

    if (!job) {
      inFlight -= 1;
      const busy = inFlight + (deps.sweeping() ? 1 : 0);
      if (!stopping && shouldExitIdle({ now: deps.now(), lastBusyAt, busy, idleExitMs: deps.idleExitMs })) {
        stopping = true;
        deps.onIdle();
      }
      return;
    }

    lastBusyAt = deps.now();
    try {
      await deps.runJob(job);
    } finally {
      inFlight -= 1;
      lastBusyAt = deps.now();
    }
  };

  return {
    tick,
    inFlight: () => inFlight,
    stop: () => {
      stopping = true;
    },
  };
}
