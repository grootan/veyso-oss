/**
 * A fixed window per key, held in memory: across two machines it allows twice
 * the rate, which is still a limit, and it needs nothing else running.
 *
 * The key is the client address, which a client can vary, so the map is swept
 * at most once a window (not on every call) and never holds more than
 * `maxKeys`: once full, a key it has not seen is refused until the next sweep.
 */
export function createRateLimit(options: {
  windowMs: number;
  perWindow: number;
  maxKeys?: number;
}): (key: string) => boolean {
  const maxKeys = options.maxKeys ?? 50_000;
  const seen = new Map<string, { count: number; resetAt: number }>();
  let nextSweepAt = 0;
  return (key) => {
    const now = Date.now();
    if (now >= nextSweepAt) {
      for (const [old, entry] of seen) if (entry.resetAt <= now) seen.delete(old);
      nextSweepAt = now + options.windowMs;
    }
    const entry = seen.get(key);
    if (!entry || entry.resetAt <= now) {
      if (!entry && seen.size >= maxKeys) return true;
      seen.set(key, { count: 1, resetAt: now + options.windowMs });
      return false;
    }
    entry.count += 1;
    return entry.count > options.perWindow;
  };
}
