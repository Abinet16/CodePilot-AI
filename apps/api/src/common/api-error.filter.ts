import { STATUS_CODES } from "node:http";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import { BadRequestException, Catch, HttpException, HttpStatus, PayloadTooLargeException } from "@nestjs/common";
import type { ApiError, ApiErrorIssue } from "@codepilot/contracts";
import type { Logger } from "@codepilot/observability";
import { currentLogContext } from "@codepilot/observability";
import { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";

export const INTERNAL_ERROR_MESSAGE = "Internal server error";
const UNAVAILABLE_MESSAGE = "Service temporarily unavailable";

/**
 * Prisma error codes meaning the database could not be reached or answered too
 * slowly: P1001 unreachable, P1002 connect timeout, P1008 operation timeout,
 * P1017 connection closed, P2024 connection pool timeout.
 */
const UNAVAILABLE_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);

interface Resolved {
  status: number;
  message: string;
  issues?: ApiErrorIssue[];
  /** Unexpected failures are logged with the full error; expected HTTP errors are not. */
  logLevel?: "warn" | "error";
}

/** "Not Found", "Too Many Requests", ...; falls back for codes Node does not name. */
export function reasonPhrase(status: number): string {
  return STATUS_CODES[status] ?? (status >= 500 ? "Internal Server Error" : "Error");
}

/** Builds the shared error body, tagged with the current request's id. */
export function apiErrorBody(status: number, message: string, issues?: ApiErrorIssue[]): ApiError {
  const { requestId } = currentLogContext();
  return {
    statusCode: status,
    error: reasonPhrase(status),
    message,
    ...(issues ? { issues } : {}),
    ...(requestId ? { requestId } : {}),
  };
}

function isIssueList(value: unknown): value is ApiErrorIssue[] {
  return (
    Array.isArray(value) &&
    value.every((i) => typeof i === "object" && i !== null && typeof (i as ApiErrorIssue).path === "string" && typeof (i as ApiErrorIssue).message === "string")
  );
}

function fromHttpException(exception: HttpException): Resolved {
  const status = exception.getStatus();
  const response = exception.getResponse();
  if (typeof response === "string") return { status, message: response };

  const body = response as { message?: unknown; issues?: unknown };
  const raw = body.message;
  const message = Array.isArray(raw) ? raw.map(String).join("; ") : typeof raw === "string" && raw.length > 0 ? raw : reasonPhrase(status);
  return { status, message, ...(isIssueList(body.issues) ? { issues: body.issues } : {}) };
}

function fromPrismaError(exception: unknown): Resolved | null {
  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    // Reached only when the route did not handle the error itself.
    if (exception.code === "P2025") return { status: HttpStatus.NOT_FOUND, message: "Not found" };
    if (exception.code === "P2002") return { status: HttpStatus.CONFLICT, message: "Conflicts with an existing resource" };
    if (UNAVAILABLE_CODES.has(exception.code)) return { status: HttpStatus.SERVICE_UNAVAILABLE, message: UNAVAILABLE_MESSAGE, logLevel: "error" };
    return null;
  }
  if (exception instanceof Prisma.PrismaClientInitializationError) {
    return { status: HttpStatus.SERVICE_UNAVAILABLE, message: UNAVAILABLE_MESSAGE, logLevel: "error" };
  }
  return null;
}

/** Maps anything a request can throw to a status and a message that is safe to send. */
export function resolveException(exception: unknown): Resolved {
  if (exception instanceof HttpException) {
    const resolved = fromHttpException(exception);
    return resolved.status >= 500 ? { ...resolved, logLevel: "warn" } : resolved;
  }
  return fromPrismaError(exception) ?? { status: HttpStatus.INTERNAL_SERVER_ERROR, message: INTERNAL_ERROR_MESSAGE, logLevel: "error" };
}

/**
 * Turns every exception into the shared ApiError envelope. Unexpected errors
 * become a generic 500 and are logged in full (with the request id from the
 * log context); their message, stack, and any SQL never reach the client.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  constructor(private readonly log: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const resolved = resolveException(exception);

    if (resolved.logLevel) {
      const fields = { err: exception instanceof Error ? exception : new Error(String(exception)), method: req.method, path: req.originalUrl.split("?")[0], status: resolved.status };
      this.log[resolved.logLevel](fields, exception instanceof HttpException ? "request failed" : "unhandled error");
    }
    // A handler that already streamed part of a response cannot be given a new status.
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(resolved.status).json(apiErrorBody(resolved.status, resolved.message, resolved.issues));
  }
}

interface BodyParserError extends Error {
  type?: string;
  status?: number;
  expose?: boolean;
}

/**
 * Express error middleware placed right after the body parser. It replaces
 * body-parser errors with HttpExceptions carrying fixed messages, so a parse
 * error never echoes the request body back, and passes them on to Nest's
 * error handler, which runs the global ApiExceptionFilter.
 */
export function bodyParserErrors() {
  return (err: unknown, _req: Request, _res: Response, next: NextFunction): void => {
    if (err instanceof HttpException || !(err instanceof Error)) return next(err);
    const parserError = err as BodyParserError;
    if (parserError.type === "entity.parse.failed") return next(new BadRequestException("Malformed JSON in request body"));
    if (parserError.type === "entity.too.large") return next(new PayloadTooLargeException("Request body is too large"));
    const status = parserError.status;
    if (parserError.expose && typeof status === "number" && status >= 400 && status < 500) return next(new HttpException(reasonPhrase(status), status));
    next(err);
  };
}
