import type { FastifyInstance, FastifyReply } from "fastify";
import { ZodError } from "zod";
import { AppError } from "@veyso/core";

interface ErrorBody {
  error: string;
  code: string;
  details?: unknown;
}

/**
 * One place that turns an internal failure into a response. Anything we did not
 * raise deliberately is reported as a generic 500: stack traces and driver
 * messages can name filesystem paths, table structure, or query fragments, none
 * of which belong in a client response.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return send(reply, 400, {
        error: "Request failed validation",
        code: "validation_error",
        details: error.flatten(),
      });
    }

    if (error instanceof AppError) {
      return send(reply, error.statusCode, { error: error.message, code: error.code, details: error.details });
    }

    // Fastify's own errors (bad JSON, payload too large) already carry a safe
    // message and a 4xx status.
    const fastifyError = error as { statusCode?: number; code?: string; message?: string };
    const status = fastifyError.statusCode ?? 500;
    if (status < 500) {
      return send(reply, status, {
        error: fastifyError.message ?? "Bad request",
        code: fastifyError.code ?? "bad_request",
      });
    }

    request.log.error({ err: error }, "unhandled request error");
    return send(reply, 500, { error: "Something went wrong", code: "internal_error" });
  });

  app.setNotFoundHandler((_request, reply) => send(reply, 404, { error: "Not found", code: "not_found" }));
}

const send = (reply: FastifyReply, status: number, body: ErrorBody) => reply.code(status).send(body);

/**
 * Prisma returns `BigInt` for byte counts, which `JSON.stringify` refuses to
 * serialise. Sizes are always well under 2^53, so a Number is lossless here.
 */
export function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? Number(item) : item))) as T;
}
