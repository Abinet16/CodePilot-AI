import { maskSecrets } from "@codepilot/agent-core";
import { isSpanContextValid, trace } from "@opentelemetry/api";
import pino from "pino";
import type { DestinationStream, Logger, LoggerOptions } from "pino";
import { currentLogContext } from "./context";

export type { Logger } from "pino";

export interface LoggerConfig {
  /** Becomes the `service` field on every line, e.g. "api" or "worker". */
  service: string;
  level?: string;
  /** Defaults to stdout. Tests pass an in-memory stream. */
  destination?: DestinationStream;
}

/**
 * Field names whose values are never logged, whatever they contain. Values are
 * replaced, not removed, so a log still shows that the field was present.
 */
export const REDACTED_PATHS = [
  "authorization",
  "cookie",
  "token",
  "apiKey",
  "password",
  "secret",
  "privateKey",
  "*.authorization",
  "*.cookie",
  "*.token",
  "*.apiKey",
  "*.password",
  "*.secret",
  "*.privateKey",
  "headers.authorization",
  "headers.cookie",
  "headers[\"set-cookie\"]",
  "*.headers.authorization",
  "*.headers.cookie",
  "*.headers[\"set-cookie\"]",
];

const MAX_DEPTH = 5;

/** Masks token-shaped strings anywhere in a log argument, whatever key they sit under. */
function maskDeep(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return maskSecrets(value);
  if (depth >= MAX_DEPTH || value === null || typeof value !== "object" || value instanceof Error) return value;
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v, depth + 1)]));
}

function traceFields(): Record<string, string> {
  const span = trace.getActiveSpan();
  const ctx = span?.spanContext();
  return ctx && isSpanContextValid(ctx) ? { traceId: ctx.traceId, spanId: ctx.spanId } : {};
}

/**
 * Structured JSON logs. Every line carries the service, an ISO timestamp, the
 * current request/job/task/run context, and the active trace and span ids, so
 * logs and traces can be joined. Secrets are masked by shape (tokens, keys,
 * bearer credentials) in messages, fields, and errors, and redacted by name.
 */
export function createLogger(config: LoggerConfig): Logger {
  const options: LoggerOptions = {
    level: config.level ?? process.env.LOG_LEVEL ?? "info",
    base: { service: config.service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: REDACTED_PATHS, censor: "[redacted]" },
    mixin: () => ({ ...currentLogContext(), ...traceFields() }),
    serializers: {
      err: (err: Error) => {
        const serialized = pino.stdSerializers.err(err);
        return { ...serialized, message: maskSecrets(serialized.message ?? ""), stack: serialized.stack ? maskSecrets(serialized.stack) : undefined };
      },
    },
    hooks: {
      logMethod(args, method) {
        return method.apply(this, args.map((arg) => maskDeep(arg)) as Parameters<typeof method>);
      },
    },
  };
  return config.destination ? pino(options, config.destination) : pino(options);
}
