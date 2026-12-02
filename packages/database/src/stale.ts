/**
 * How long a claimed job or deletion may go quiet before it counts as abandoned.
 *
 * One number for the queue, the deletions and the API's count of waiting work,
 * so what the API thinks a worker would pick up is what a worker picks up.
 */
export const STALE_AFTER_MINUTES = Number(process.env.JOB_STALE_MINUTES ?? 15);
