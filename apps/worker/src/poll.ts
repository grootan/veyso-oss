export interface PollDeps<J> {
  concurrency(): number;
  claimJob(): Promise<J | null>;
  runJob(job: J): Promise<void>;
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
 * The worker's poll: claim a job and run it.
 *
 * A slot is taken before the claim, not after it. The interval fires every
 * 1.5 s whether or not the last tick has finished, so with a slow database one
 * tick can still be claiming while another starts. Were the claim not counted,
 * the worker could claim more jobs than it may run, and a shutdown would not
 * wait for the job the claim was about to hand over, its attempt already
 * counted.
 */
export function createPoller<J>(deps: PollDeps<J>): Poller {
  let inFlight = 0;
  let stopping = false;

  const tick = async (): Promise<void> => {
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
      return;
    }

    try {
      await deps.runJob(job);
    } finally {
      inFlight -= 1;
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
