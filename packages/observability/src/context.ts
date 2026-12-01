import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Identifiers that tie a log line to the work it belongs to. Set once at the
 * edge (an HTTP request, a queue job, a model call) and carried through every
 * await, so code deep in a stage logs them without passing them around.
 * Only identifiers belong here: never tokens, prompts, or repository content.
 */
export interface LogContext {
  requestId?: string;
  jobId?: string;
  taskId?: string;
  runId?: string;
  stage?: string;
}

const storage = new AsyncLocalStorage<LogContext>();

/** Runs `fn` with `fields` added to the current context; inner scopes inherit and may override. */
export function withLogContext<T>(fields: LogContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...fields }, fn);
}

export function currentLogContext(): LogContext {
  return storage.getStore() ?? {};
}
