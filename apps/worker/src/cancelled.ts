/**
 * Thrown when a job is stopped on purpose, rather than failing.
 *
 * Its own module so the worker's entrypoint and the render pipeline can both
 * name it without importing each other — the entrypoint already imports the
 * pipeline, and the pipeline importing the entrypoint back would close the
 * circle.
 */
export class Cancelled extends Error {
  constructor() {
    super("Cancelled");
    this.name = "Cancelled";
  }
}

/**
 * Whether a rejection is Remotion giving up because we asked it to.
 *
 * Remotion rejects a cancelled render with an ordinary Error, so the message is
 * the only thing to go on. Matched loosely, and only ever consulted after we
 * have already fired the signal ourselves — a false positive would have to be a
 * render that happened to fail with the word "cancel" in it, in the window
 * after somebody cancelled it, which is the same answer either way.
 */
export function isCancellation(error: unknown): boolean {
  if (error instanceof Cancelled) return true;
  const message = error instanceof Error ? error.message : "";
  return /cancel/i.test(message);
}
