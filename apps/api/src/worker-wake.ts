import { limits } from "@veyso/core";
import { pendingWork, type PendingWork } from "@veyso/database";

/**
 * Starts stopped worker machines when there is work for them.
 *
 * Workers stop themselves after a quiet spell (apps/worker/src/idle.ts), so
 * something that is always up has to start them again, and the API is. It runs
 * right after a job is added, so nobody waits for a timer, and once a minute,
 * so a retry or a job whose worker died is never left
 * waiting for somebody to click something.
 *
 * It only ever starts machines. Stopping is the worker's own decision, made
 * when it knows it has nothing in hand, which the API cannot know.
 */

export interface FlyMachine {
  id: string;
  state: string;
}

export interface WorkerWaker {
  /** One pass: count the work, start what is needed. How many it started. Never throws. */
  wake(): Promise<number>;
  /** A pass shortly, folding a burst of jobs into one. Returns at once. */
  nudge(): void;
}

export interface WorkerWakerOptions {
  app: string;
  token: string;
  /** Jobs one worker machine takes at a time: the worker's WORKER_CONCURRENCY. */
  concurrency: number;
  max: number;
  fetch?: typeof fetch;
  pending?: () => Promise<PendingWork>;
  log?: { info(line: string): void; warn(line: string): void };
  timeoutMs?: number;
  debounceMs?: number;
}

const AWAKE = new Set(["started", "starting"]);
const STARTABLE = new Set(["stopped", "suspended"]);

/**
 * Machines for the jobs waiting plus the jobs running: a machine busy with a
 * render is not free for the next one, so a second job wakes a second machine
 * rather than queueing behind the first.
 */
export function machinesWanted(input: {
  claimable: number;
  running: number;
  sweepNeeded: boolean;
  concurrency: number;
  max: number;
}): number {
  const forJobs = Math.ceil((input.claimable + input.running) / Math.max(1, input.concurrency));
  return Math.min(input.max, Math.max(forJobs, input.sweepNeeded ? 1 : 0));
}

/**
 * The stopped machines to start, in id order. Both API machines run this at
 * once; the fixed order means they pick the same one, and starting a started
 * machine does nothing. One that is stopping is left for the next pass.
 */
export function machinesToStart(machines: FlyMachine[], wanted: number): string[] {
  const awake = machines.filter((machine) => AWAKE.has(machine.state)).length;
  return machines
    .filter((machine) => STARTABLE.has(machine.state))
    .map((machine) => machine.id)
    .sort()
    .slice(0, Math.max(0, wanted - awake));
}

export function createWorkerWaker(options: WorkerWakerOptions): WorkerWaker {
  const call = options.fetch ?? fetch;
  const pending = options.pending ?? (() => pendingWork());
  const log = options.log ?? { info: console.info, warn: console.warn };
  const timeoutMs = options.timeoutMs ?? 5000;
  const debounceMs = options.debounceMs ?? 500;
  const base = `https://api.machines.dev/v1/apps/${encodeURIComponent(options.app)}/machines`;
  // `fly tokens create` prints "FlyV1 fm2_…", which is the whole header value.
  const authorization = options.token.startsWith("FlyV1 ") ? options.token : `Bearer ${options.token}`;

  const fly = async (path: string, method: "GET" | "POST"): Promise<unknown> => {
    const response = await call(`${base}${path}`, {
      method,
      headers: { authorization },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Fly ${method} machines${path} answered ${response.status}`);
    return method === "GET" ? response.json() : null;
  };

  const pass = async (): Promise<number> => {
    try {
      const work = await pending();
      const wanted = machinesWanted({
        claimable: work.claimable,
        running: work.running,
        sweepNeeded: work.deadJobs,
        concurrency: options.concurrency,
        max: options.max,
      });
      // An idle minute asks Fly nothing: two API machines polling it forever
      // for an empty queue would be traffic for no reason.
      if (wanted === 0) return 0;
      const machines = (await fly("", "GET")) as FlyMachine[];
      const start = machinesToStart(machines, wanted);
      for (const id of start) {
        log.info(`[wake] starting worker ${id} (${work.claimable} jobs waiting)`);
        await fly(`/${encodeURIComponent(id)}/start`, "POST");
      }
      return start.length;
    } catch (error) {
      // The message only: it names the call and the status, never the token.
      log.warn(`[wake] could not wake workers: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  };

  // One pass at a time. A wake asked for during a pass runs once more after
  // it, since the pass may have counted before the new job was written.
  let running: Promise<number> | null = null;
  let again = false;
  const wake = (): Promise<number> => {
    if (running) {
      again = true;
      return running;
    }
    running = pass().finally(() => {
      running = null;
      if (again) {
        again = false;
        void wake();
      }
    });
    return running;
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  const nudge = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void wake();
    }, debounceMs);
    timer.unref?.();
  };

  return { wake, nudge };
}

/** Null, and so no waking, unless both the worker app and a token for it are set. */
export function workerWakerFromEnv(env: NodeJS.ProcessEnv = process.env): WorkerWaker | null {
  const app = env.FLY_WORKER_APP?.trim();
  const token = env.FLY_WORKER_TOKEN?.trim();
  if (!app || !token) return null;
  const max = Number(env.WORKER_MAX_MACHINES ?? 2);
  return createWorkerWaker({
    app,
    token,
    concurrency: limits.workerConcurrency,
    max: Number.isFinite(max) && max > 0 ? max : 2,
  });
}
