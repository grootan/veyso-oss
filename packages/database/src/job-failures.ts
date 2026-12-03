import { Prisma } from "@prisma/client";
import { AppError } from "@veyso/core";
import { prisma } from "./client.js";

export const JOB_FAILURE_KEEP_DAYS = 90;
/** The most a stack, or a failure's serialised details, may take. */
export const JOB_FAILURE_MAX_TEXT = 8192;

/**
 * The stack, with every `cause` after it, so a wrapped error still shows where
 * it started. Capped from the front: the top of the stack is the useful end.
 */
export function failureStack(error: unknown): string | null {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth += 1) {
    parts.push(`${depth ? "Caused by: " : ""}${current.stack ?? `${current.name}: ${current.message}`}`);
    current = (current as { cause?: unknown }).cause;
  }
  return parts.length ? parts.join("\n").slice(0, JOB_FAILURE_MAX_TEXT) : null;
}

/**
 * An error's details as something a JSON column can hold, at most 8 KB.
 * Anything too big, circular or not serialisable is kept as text instead of
 * costing the record.
 */
export function failureDetails(details: unknown): Prisma.InputJsonValue | null {
  if (details === undefined || details === null) return null;
  let json: string;
  try {
    json = JSON.stringify(details, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
  } catch {
    return { unserialisable: String(details).slice(0, JOB_FAILURE_MAX_TEXT) };
  }
  if (json === undefined) return null;
  if (json.length > JOB_FAILURE_MAX_TEXT) return { truncated: true, text: json.slice(0, JOB_FAILURE_MAX_TEXT) };
  return JSON.parse(json) as Prisma.InputJsonValue;
}

/**
 * Writes one failed try of a job, and never fails the caller.
 *
 * The worker decides about retrying from the error itself; a record that could
 * not be written must not change that, so this only logs.
 */
export async function recordJobFailure(input: {
  jobId: string;
  attempt: number;
  step: string | null;
  error: unknown;
  retryable: boolean;
}): Promise<void> {
  try {
    const { error } = input;
    const message = error instanceof Error ? error.message : String(error);
    await prisma.jobFailure.create({
      data: {
        jobId: input.jobId,
        attempt: input.attempt,
        step: input.step,
        message: message.slice(0, JOB_FAILURE_MAX_TEXT),
        code: error instanceof AppError ? error.code : null,
        retryable: input.retryable,
        stack: failureStack(error),
        details: failureDetails(error instanceof AppError ? error.details : undefined) ?? Prisma.DbNull,
      },
    });
  } catch (error) {
    console.warn("[job-failures] could not record a failure", { jobId: input.jobId, error });
  }
}

/** Deletes what is past keeping. Returns how many went. */
export async function sweepOldJobFailures(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - JOB_FAILURE_KEEP_DAYS * 86400_000);
  const { count } = await prisma.jobFailure.deleteMany({ where: { createdAt: { lt: before } } });
  return count;
}
