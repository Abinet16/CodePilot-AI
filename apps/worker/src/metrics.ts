import type { TaskStatus } from "@codepilot/contracts";
import type { Attributes, Counter, Histogram, Meter } from "@codepilot/observability";
import { ValueType, getMeter } from "@codepilot/observability";

/**
 * The worker's OpenTelemetry metrics (ADR 0020). Every attribute is a bounded
 * name: a stage or status name, an outcome, a queue state, a provider, a
 * configured model, an allowlisted executable. Never a task, job, repository,
 * or user id, never a path, prompt, or command line: those belong on spans
 * and log lines, which are per event, not on time series.
 */
export const METRICS = {
  queueJobs: "codepilot.queue.jobs",
  stageDuration: "codepilot.stage.duration",
  taskOutcomes: "codepilot.task.outcomes",
  modelTokens: "codepilot.model.tokens",
  sandboxRunDuration: "codepilot.sandbox.run.duration",
} as const;

/** Queue states sampled for the queue depth gauge. */
export const QUEUE_STATES = ["waiting", "active", "delayed", "failed"] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

/** How a stage handler ended. */
export type StageOutcome = "ok" | "error" | "timeout" | "aborted";

/** What a task job ended with: the status it stopped at, "superseded", or a failed attempt. */
export type TaskOutcome = TaskStatus | "superseded" | "job_failed";

/** The part of a BullMQ queue the depth gauge needs. */
export interface QueueCounts {
  readonly name: string;
  getJobCounts(...states: QueueState[]): Promise<Record<string, number>>;
}

/** Stage and sandbox durations range from milliseconds to the stage timeouts (tens of minutes). */
const DURATION_BUCKETS_SECONDS = [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600];

/** A queue that does not answer within this is skipped for one collection, not waited on. */
const QUEUE_SAMPLE_TIMEOUT_MS = 2_000;

export class WorkerMetrics {
  private readonly stageDuration: Histogram;
  private readonly taskOutcomes: Counter;
  private readonly modelTokens: Counter;
  private readonly sandboxRunDuration: Histogram;

  constructor(private readonly meter: Meter = getMeter()) {
    this.stageDuration = meter.createHistogram(METRICS.stageDuration, {
      description: "Wall-clock time of one pipeline stage, by stage and outcome",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS_SECONDS },
    });
    this.taskOutcomes = meter.createCounter(METRICS.taskOutcomes, {
      description: "Task jobs finished, by the status the task stopped at (or job_failed for a failed attempt)",
      unit: "{job}",
      valueType: ValueType.INT,
    });
    this.modelTokens = meter.createCounter(METRICS.modelTokens, {
      description: "Model tokens used, by provider, configured model, and token type",
      unit: "{token}",
      valueType: ValueType.INT,
    });
    this.sandboxRunDuration = meter.createHistogram(METRICS.sandboxRunDuration, {
      description: "Wall-clock time of one sandbox command, by executable, network mode, and status",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS_SECONDS },
    });
  }

  recordStage(stage: TaskStatus, outcome: StageOutcome, durationMs: number): void {
    this.stageDuration.record(durationMs / 1000, { "codepilot.stage": stage, "codepilot.stage.outcome": outcome });
  }

  recordTaskOutcome(outcome: TaskOutcome): void {
    this.taskOutcomes.add(1, { "codepilot.task.outcome": outcome });
  }

  recordModelTokens(provider: string, model: string, usage: { input: number; output: number; cacheRead: number; cacheCreation: number }): void {
    const base: Attributes = { "gen_ai.system": provider, "gen_ai.request.model": model };
    const types: Array<[string, number]> = [
      ["input", usage.input],
      ["output", usage.output],
      ["cache_read", usage.cacheRead],
      ["cache_creation", usage.cacheCreation],
    ];
    for (const [type, count] of types) {
      if (count > 0) this.modelTokens.add(count, { ...base, "gen_ai.token.type": type });
    }
  }

  recordSandboxRun(executable: string, network: string, status: string, durationMs: number): void {
    this.sandboxRunDuration.record(durationMs / 1000, {
      "codepilot.sandbox.executable": executable,
      "codepilot.sandbox.network": network,
      "codepilot.sandbox.status": status,
    });
  }

  /**
   * Reports the number of jobs per state in each queue whenever metrics are
   * collected (every export interval). A queue that fails or does not answer
   * in time is left out of that collection, so its series goes stale instead
   * of reporting a false zero.
   */
  observeQueueDepth(queues: readonly QueueCounts[]): void {
    const gauge = this.meter.createObservableGauge(METRICS.queueJobs, {
      description: "Jobs in a queue, by state, sampled at each metrics collection",
      unit: "{job}",
      valueType: ValueType.INT,
    });
    gauge.addCallback(async (result) => {
      await Promise.all(
        queues.map(async (queue) => {
          const counts = await sampleWithTimeout(queue);
          if (!counts) return;
          for (const state of QUEUE_STATES) {
            result.observe(counts[state] ?? 0, { "messaging.destination.name": queue.name, "codepilot.queue.state": state });
          }
        }),
      );
    });
  }
}

async function sampleWithTimeout(queue: QueueCounts): Promise<Record<string, number> | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), QUEUE_SAMPLE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([queue.getJobCounts(...QUEUE_STATES).catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

let shared: WorkerMetrics | null = null;

/**
 * The worker's metrics on the global meter, created on first use. main()
 * starts telemetry before anything calls this, so the instruments are real
 * when an OTLP endpoint is configured and no-ops otherwise.
 */
export function workerMetrics(): WorkerMetrics {
  shared ??= new WorkerMetrics();
  return shared;
}
