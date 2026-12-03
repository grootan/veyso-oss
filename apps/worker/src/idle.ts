/**
 * When a worker with nothing to do stops itself.
 *
 * Fly bills a started machine by the second whether it renders or not. A
 * worker that exits cleanly after a quiet spell leaves its machine stopped (the
 * restart policy is on-failure), and the API starts it again when work arrives
 * (apps/api/src/worker-wake.ts). Unset means never: local development and tests
 * keep their worker up.
 */
export function idleExitMsFrom(env: NodeJS.ProcessEnv): number {
  const value = Number(env.WORKER_IDLE_EXIT_MS ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** `busy` is jobs in flight, plus a sweep still running. */
export function shouldExitIdle(state: { now: number; lastBusyAt: number; busy: number; idleExitMs: number }): boolean {
  if (state.idleExitMs <= 0 || state.busy > 0) return false;
  return state.now - state.lastBusyAt >= state.idleExitMs;
}
