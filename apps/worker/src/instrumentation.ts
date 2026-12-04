import type { TaskStatus } from "@codepilot/contracts";
import type { Logger } from "@codepilot/observability";
import { createLogger, withLogContext, withSpan } from "@codepilot/observability";
import type { SandboxResult, SandboxRunRequest } from "@codepilot/sandbox-runner";
import type { SandboxRunner } from "./checks/checks-stage";
import type { ModelRequest, ModelResponse, StructuredModel } from "./model/structured-model";
import type { StageOutcome, WorkerMetrics } from "./metrics";
import { workerMetrics } from "./metrics";
import type { StageHandler } from "./pipeline";
import { StageTimeoutError } from "./pipeline";

let logger: Logger | null = null;

/** The worker's logger, created on first use so tests can set LOG_LEVEL before it exists. */
export function workerLogger(): Logger {
  logger ??= createLogger({ service: "worker" });
  return logger;
}

/**
 * Wraps each stage handler in a span, start/finish log lines, and a duration
 * measurement by stage and outcome. The stage is added to the log context, so
 * everything the stage logs carries it.
 */
export function instrumentStages(
  stages: Partial<Record<TaskStatus, StageHandler>>,
  log: Logger,
  metrics: WorkerMetrics = workerMetrics(),
): Partial<Record<TaskStatus, StageHandler>> {
  const wrapped: Partial<Record<TaskStatus, StageHandler>> = {};
  for (const [status, handler] of Object.entries(stages) as Array<[TaskStatus, StageHandler]>) {
    wrapped[status] = (ctx) =>
      withLogContext({ taskId: ctx.taskId, stage: status }, () =>
        withSpan(`stage ${status}`, { "codepilot.task.id": ctx.taskId, "codepilot.stage": status }, async (span) => {
          const started = performance.now();
          log.info("stage started");
          try {
            const next = await handler(ctx);
            const durationMs = performance.now() - started;
            span.setAttribute("codepilot.stage.next", next);
            metrics.recordStage(status, "ok", durationMs);
            log.info({ next, durationMs: Math.round(durationMs) }, "stage finished");
            return next;
          } catch (err) {
            const durationMs = performance.now() - started;
            metrics.recordStage(status, stageOutcome(ctx.signal), durationMs);
            log.warn({ err, durationMs: Math.round(durationMs), aborted: ctx.signal.aborted }, "stage did not finish");
            throw err;
          }
        }),
      );
  }
  return wrapped;
}

/** Why a stage that threw stopped: its own error, its timeout, or a cancellation or shutdown. */
function stageOutcome(signal: AbortSignal): StageOutcome {
  if (!signal.aborted) return "error";
  return signal.reason instanceof StageTimeoutError ? "timeout" : "aborted";
}

/**
 * Traces and logs every model call with the OpenTelemetry GenAI attribute
 * names, and counts its tokens. Only the model, token counts, and outcome are
 * recorded: never the prompt or the answer, which contain repository code.
 */
export function traceModel(model: StructuredModel, provider: string, log: Logger, metrics: WorkerMetrics = workerMetrics()): StructuredModel {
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
          // The configured model, not the response's: providers may answer with dated variants.
          metrics.recordModelTokens(provider, model.model, {
            input: usage.inputTokens,
            output: usage.outputTokens,
            cacheRead: usage.cacheReadInputTokens,
            cacheCreation: usage.cacheCreationInputTokens,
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

/** Traces, logs, and measures every sandbox command: what ran, how it ended, and how long it took. Never its output. */
export function traceSandbox(sandbox: SandboxRunner, log: Logger, metrics: WorkerMetrics = workerMetrics()): SandboxRunner {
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
          metrics.recordSandboxRun(request.executable, request.network, result.status, result.durationMs);
          log[result.status === "PASSED" ? "info" : "warn"](
            { executable: request.executable, network: request.network, status: result.status, exitCode: result.exitCode, limitExceeded: result.limitExceeded, durationMs: result.durationMs },
            "sandbox command finished",
          );
          return result;
        },
      ),
  };
}
