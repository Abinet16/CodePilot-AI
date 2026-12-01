import type { TaskStatus } from "@codepilot/contracts";
import type { Logger } from "@codepilot/observability";
import { createLogger, withLogContext, withSpan } from "@codepilot/observability";
import type { SandboxResult, SandboxRunRequest } from "@codepilot/sandbox-runner";
import type { SandboxRunner } from "./checks/checks-stage";
import type { ModelRequest, ModelResponse, StructuredModel } from "./model/structured-model";
import type { StageHandler } from "./pipeline";

let logger: Logger | null = null;

/** The worker's logger, created on first use so tests can set LOG_LEVEL before it exists. */
export function workerLogger(): Logger {
  logger ??= createLogger({ service: "worker" });
  return logger;
}

/**
 * Wraps each stage handler in a span and start/finish log lines. The stage is
 * added to the log context, so everything the stage logs carries it.
 */
export function instrumentStages(stages: Partial<Record<TaskStatus, StageHandler>>, log: Logger): Partial<Record<TaskStatus, StageHandler>> {
  const wrapped: Partial<Record<TaskStatus, StageHandler>> = {};
  for (const [status, handler] of Object.entries(stages) as Array<[TaskStatus, StageHandler]>) {
    wrapped[status] = (ctx) =>
      withLogContext({ taskId: ctx.taskId, stage: status }, () =>
        withSpan(`stage ${status}`, { "codepilot.task.id": ctx.taskId, "codepilot.stage": status }, async (span) => {
          const started = performance.now();
          log.info("stage started");
          try {
            const next = await handler(ctx);
            span.setAttribute("codepilot.stage.next", next);
            log.info({ next, durationMs: Math.round(performance.now() - started) }, "stage finished");
            return next;
          } catch (err) {
            log.warn({ err, durationMs: Math.round(performance.now() - started), aborted: ctx.signal.aborted }, "stage did not finish");
            throw err;
          }
        }),
      );
  }
  return wrapped;
}

/**
 * Traces and logs every model call with the OpenTelemetry GenAI attribute
 * names. Only the model, token counts, and outcome are recorded: never the
 * prompt or the answer, which contain repository code.
 */
export function traceModel(model: StructuredModel, provider: string, log: Logger): StructuredModel {
  return {
    model: model.model,
    generate: (request: ModelRequest): Promise<ModelResponse> =>
      withSpan("gen_ai.generate", { "gen_ai.system": provider, "gen_ai.request.model": model.model, "gen_ai.request.max_tokens": request.maxOutputTokens }, async (span) => {
        const started = performance.now();
        try {
          const response = await model.generate(request);
          const usage = response.usage;
          span.setAttributes({
            "gen_ai.response.model": response.model,
            "gen_ai.usage.input_tokens": usage.inputTokens + usage.cacheCreationInputTokens + usage.cacheReadInputTokens,
            "gen_ai.usage.output_tokens": usage.outputTokens,
            "codepilot.model.valid_json": response.output !== null,
          });
          log.info(
            {
              provider,
              model: response.model,
              inputTokens: usage.inputTokens,
              cachedInputTokens: usage.cacheReadInputTokens,
              outputTokens: usage.outputTokens,
              validJson: response.output !== null,
              durationMs: Math.round(performance.now() - started),
            },
            "model call finished",
          );
          return response;
        } catch (err) {
          log.warn({ provider, model: model.model, err, durationMs: Math.round(performance.now() - started) }, "model call failed");
          throw err;
        }
      }),
  };
}

/** Traces and logs every sandbox command: what ran, how it ended, and how long it took. Never its output. */
export function traceSandbox(sandbox: SandboxRunner, log: Logger): SandboxRunner {
  return {
    ready: (image) => sandbox.ready(image),
    run: (request: SandboxRunRequest): Promise<SandboxResult> =>
      withSpan(
        "sandbox.run",
        { "codepilot.sandbox.executable": request.executable, "codepilot.sandbox.network": request.network, "codepilot.sandbox.image": request.image },
        async (span) => {
          const result = await sandbox.run(request);
          span.setAttributes({
            "codepilot.sandbox.status": result.status,
            "codepilot.sandbox.duration_ms": result.durationMs,
            ...(result.exitCode !== null ? { "process.exit.code": result.exitCode } : {}),
            ...(result.limitExceeded ? { "codepilot.sandbox.limit_exceeded": result.limitExceeded } : {}),
          });
          log[result.status === "PASSED" ? "info" : "warn"](
            { executable: request.executable, network: request.network, status: result.status, exitCode: result.exitCode, limitExceeded: result.limitExceeded, durationMs: result.durationMs },
            "sandbox command finished",
          );
          return result;
        },
      ),
  };
}
