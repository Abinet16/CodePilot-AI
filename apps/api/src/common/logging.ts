import { randomUUID } from "node:crypto";
import type { LoggerService } from "@nestjs/common";
import type { Logger } from "@codepilot/observability";
import { SpanKind, SpanStatusCode, createLogger, trace, withLogContext } from "@codepilot/observability";
import type { NextFunction, Request, Response } from "express";

let logger: Logger | null = null;

/** The API's logger, created on first use so tests can set LOG_LEVEL before it exists. */
export function apiLogger(): Logger {
  logger ??= createLogger({ service: "api" });
  return logger;
}

/** Routes Nest's own logs (bootstrap, unhandled exceptions, `new Logger(...)`) into the structured logger. */
export class NestLogger implements LoggerService {
  constructor(private readonly target: Logger) {}

  private write(level: "info" | "warn" | "error" | "debug" | "trace" | "fatal", message: unknown, rest: unknown[]): void {
    const context = typeof rest.at(-1) === "string" ? (rest.at(-1) as string) : undefined;
    const stack = level === "error" && typeof rest[0] === "string" && rest.length > 1 ? rest[0] : undefined;
    const text = message instanceof Error ? message.message : typeof message === "string" ? message : JSON.stringify(message);
    this.target[level]({ ...(context ? { context } : {}), ...(message instanceof Error ? { err: message } : {}), ...(stack ? { stack } : {}) }, text);
  }

  log(message: unknown, ...rest: unknown[]): void {
    this.write("info", message, rest);
  }
  error(message: unknown, ...rest: unknown[]): void {
    this.write("error", message, rest);
  }
  warn(message: unknown, ...rest: unknown[]): void {
    this.write("warn", message, rest);
  }
  debug(message: unknown, ...rest: unknown[]): void {
    this.write("debug", message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]): void {
    this.write("trace", message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]): void {
    this.write("fatal", message, rest);
  }
}

/** An incoming id is reused only if it is short and plain; anything else is replaced. */
const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Gives each request an id (echoed as x-request-id), a server span, and one
 * completion log line. Everything logged while handling the request carries
 * the id. Only the path is recorded, never the query string: the OAuth
 * callback carries its code and state there.
 */
export function requestContext(log: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header("x-request-id");
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader("x-request-id", requestId);
    const path = req.originalUrl.split("?")[0] ?? "/";
    const started = performance.now();

    withLogContext({ requestId }, () => {
      trace.getTracer("codepilot").startActiveSpan(
        `HTTP ${req.method}`,
        { kind: SpanKind.SERVER, attributes: { "http.request.method": req.method, "url.path": path, "codepilot.request.id": requestId } },
        (span) => {
          res.on("finish", () => {
            const route = req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : undefined;
            const status = res.statusCode;
            if (route) {
              span.updateName(`${req.method} ${route}`);
              span.setAttribute("http.route", route);
            }
            span.setAttribute("http.response.status_code", status);
            if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
            span.end();

            const fields = { method: req.method, path, ...(route ? { route } : {}), status, durationMs: Math.round(performance.now() - started) };
            // Health probes run every few seconds; keep them out of normal logs.
            if (path.endsWith("/health") && status < 500) log.debug(fields, "request completed");
            else log[status >= 500 ? "error" : status >= 400 ? "warn" : "info"](fields, "request completed");
          });
          next();
        },
      );
    });
  };
}
