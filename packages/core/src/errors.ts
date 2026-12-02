/** Errors that carry an HTTP status so the API can translate them without leaking internals. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly statusCode = 500,
    readonly code = "internal_error",
    readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, 400, "validation_error", details);
  }
}

export class NotFoundError extends AppError {
  constructor(what = "Resource") {
    super(`${what} not found`, 404, "not_found");
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, "conflict");
  }
}

/**
 * The request is fine; the server cannot honour it until keys are configured.
 *
 * Distinct from `ValidationError` because nothing about the input is wrong, and
 * the client needs to tell the two apart: this one is answered by opening
 * Settings, not by correcting the request. `details.providers` names which.
 */
export class ProviderNotConfiguredError extends AppError {
  constructor(message: string, providers: string[]) {
    super(message, 409, "provider_not_configured", { providers });
  }
}

/** What a customer is told when the file they gave us has nothing we can read. */
export const INVALID_MEDIA_MESSAGE =
  "This recording is invalid: there's no video data to process. It may be empty or damaged. Please record or upload it again.";

/**
 * A file the customer gave us that holds nothing we can read: empty, cut off,
 * damaged, or not a video at all. Not retryable: it fails the same way every
 * time. What the tool said goes in `details`, for the logs.
 */
export class InvalidMediaError extends AppError {
  constructor(message = INVALID_MEDIA_MESSAGE, details?: unknown) {
    super(message, 422, "invalid_media", details);
  }
}

export class ProviderError extends AppError {
  /** `retryable` drives the worker's retry policy: only transient faults are retried. */
  constructor(
    message: string,
    readonly retryable = false,
    details?: unknown,
  ) {
    super(message, 502, "provider_error", details);
  }
}
