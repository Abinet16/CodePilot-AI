import { Writable } from "node:stream";
import type { InMemoryMetrics, RecordedPoint } from "@codepilot/observability";
import { createLogger, startInMemoryMetrics } from "@codepilot/observability";
import type { SandboxRunRequest } from "@codepilot/sandbox-runner";
import { instrumentStages, traceModel, traceSandbox } from "./instrumentation";
import type { QueueCounts } from "./metrics";
import { METRICS, WorkerMetrics } from "./metrics";
import type { StructuredModel } from "./model/structured-model";
import { StageTimeoutError } from "./pipeline";

const silent = createLogger({ service: "worker", level: "silent", destination: new Writable({ write: (_c, _e, done) => done() }) });

const TASK_ID = "3f0c6a8e-1b2d-4c5e-9f00-0123456789ab";
const JOB_ID = "run-task:3f0c6a8e-1b2d-4c5e-9f00-0123456789ab:1";
const REPOSITORY = "acme/secret-project";

/** The only attribute keys a worker metric may carry (ADR 0020). */
const ALLOWED_KEYS = new Set([
  "codepilot.stage",
  "codepilot.stage.outcome",
  "codepilot.task.outcome",
  "gen_ai.system",
  "gen_ai.request.model",
  "gen_ai.token.type",
  "codepilot.sandbox.executable",
  "codepilot.sandbox.network",
  "codepilot.sandbox.status",
  "messaging.destination.name",
  "codepilot.queue.state",
]);

function sandboxRequest(): SandboxRunRequest {
  return {
    image: "codepilot/sandbox-node:22",
    workspaceDir: `/var/lib/codepilot/workspaces/${TASK_ID}/repo`,
    cacheDir: `/var/lib/codepilot/workspaces/${TASK_ID}/cache`,
    executable: "pnpm",
    args: ["test", "--", REPOSITORY],
    timeoutMs: 60_000,
    network: "none",
    limits: { memoryMb: 512, cpus: 1, pids: 64, tmpfsMb: 64 },
    maxOutputBytes: 4_096,
  };
}

describe("worker metrics", () => {
  let recorded: InMemoryMetrics;
  let metrics: WorkerMetrics;
  beforeEach(() => {
    recorded = startInMemoryMetrics();
    metrics = new WorkerMetrics();
  });
  afterEach(async () => {
    await recorded.shutdown();
  });

  const points = async (name: string): Promise<RecordedPoint[]> => (await recorded.collect()).get(name) ?? [];

  it("records stage durations by stage and outcome", async () => {
    const stages = instrumentStages(
      {
        PLANNING: async () => "AWAITING_PLAN_APPROVAL",
        ANALYZING: async () => Promise.reject(new Error("clone failed")),
      },
      silent,
      metrics,
    );
    await stages.PLANNING!({ taskId: TASK_ID, signal: new AbortController().signal });
    await expect(stages.ANALYZING!({ taskId: TASK_ID, signal: new AbortController().signal })).rejects.toThrow("clone failed");

    const timedOut = new AbortController();
    timedOut.abort(new StageTimeoutError("RUNNING_CHECKS", 1_000));
    const slow = instrumentStages({ RUNNING_CHECKS: async () => Promise.reject(new Error("killed")) }, silent, metrics);
    await expect(slow.RUNNING_CHECKS!({ taskId: TASK_ID, signal: timedOut.signal })).rejects.toThrow("killed");

    const cancelled = new AbortController();
    cancelled.abort();
    const patch = instrumentStages({ GENERATING_PATCH: async () => Promise.reject(new Error("aborted")) }, silent, metrics);
    await expect(patch.GENERATING_PATCH!({ taskId: TASK_ID, signal: cancelled.signal })).rejects.toThrow("aborted");

    const durations = await points(METRICS.stageDuration);
    expect(durations.map((p) => p.attributes).sort((a, b) => String(a["codepilot.stage"]).localeCompare(String(b["codepilot.stage"])))).toEqual([
      { "codepilot.stage": "ANALYZING", "codepilot.stage.outcome": "error" },
      { "codepilot.stage": "GENERATING_PATCH", "codepilot.stage.outcome": "aborted" },
      { "codepilot.stage": "PLANNING", "codepilot.stage.outcome": "ok" },
      { "codepilot.stage": "RUNNING_CHECKS", "codepilot.stage.outcome": "timeout" },
    ]);
    for (const point of durations) {
      expect(point.count).toBe(1);
      expect(point.value).toBeGreaterThanOrEqual(0);
    }
  });

  it("counts task outcomes by final status", async () => {
    metrics.recordTaskOutcome("READY_FOR_REVIEW");
    metrics.recordTaskOutcome("READY_FOR_REVIEW");
    metrics.recordTaskOutcome("job_failed");

    expect(await points(METRICS.taskOutcomes)).toEqual(
      expect.arrayContaining([
        { attributes: { "codepilot.task.outcome": "READY_FOR_REVIEW" }, value: 2 },
        { attributes: { "codepilot.task.outcome": "job_failed" }, value: 1 },
      ]),
    );
  });

  it("counts model tokens by provider, configured model, and type, skipping zero counts", async () => {
    const model: StructuredModel = {
      model: "claude-opus-5-5",
      generate: async () => ({
        output: { plan: "x" },
        problem: null,
        model: "claude-opus-5-5-20261101",
        usage: { inputTokens: 900, outputTokens: 120, cacheCreationInputTokens: 0, cacheReadInputTokens: 100 },
      }),
    };
    await traceModel(model, "anthropic", silent, metrics).generate({ system: "s", prompt: "p", schema: {}, maxOutputTokens: 1_000, signal: new AbortController().signal });

    const base = { "gen_ai.system": "anthropic", "gen_ai.request.model": "claude-opus-5-5" };
    const tokens = await points(METRICS.modelTokens);
    expect(tokens).toHaveLength(3);
    expect(tokens).toEqual(
      expect.arrayContaining([
        { attributes: { ...base, "gen_ai.token.type": "input" }, value: 900 },
        { attributes: { ...base, "gen_ai.token.type": "output" }, value: 120 },
        { attributes: { ...base, "gen_ai.token.type": "cache_read" }, value: 100 },
      ]),
    );
  });

  it("records sandbox run durations in seconds by executable, network, and status", async () => {
    const sandbox = traceSandbox(
      {
        ready: async () => true,
        run: async () => ({ status: "FAILED", exitCode: 1, output: "expected 4", outputTruncated: false, durationMs: 1_500, limitExceeded: null, error: null }),
      },
      silent,
      metrics,
    );
    await sandbox.run(sandboxRequest());

    expect(await points(METRICS.sandboxRunDuration)).toEqual([
      { attributes: { "codepilot.sandbox.executable": "pnpm", "codepilot.sandbox.network": "none", "codepilot.sandbox.status": "FAILED" }, value: 1.5, count: 1 },
    ]);
  });

  it("samples queue depth per state at collection time, and skips a queue that fails", async () => {
    let waiting = 3;
    const healthy: QueueCounts = { name: "agent-tasks", getJobCounts: async () => ({ waiting, active: 1, delayed: 0, failed: 2, completed: 50 }) };
    const broken: QueueCounts = { name: "broken", getJobCounts: async () => Promise.reject(new Error("Connection is closed")) };
    metrics.observeQueueDepth([healthy, broken]);

    const first = await points(METRICS.queueJobs);
    expect(first).toEqual(
      expect.arrayContaining([
        { attributes: { "messaging.destination.name": "agent-tasks", "codepilot.queue.state": "waiting" }, value: 3 },
        { attributes: { "messaging.destination.name": "agent-tasks", "codepilot.queue.state": "active" }, value: 1 },
        { attributes: { "messaging.destination.name": "agent-tasks", "codepilot.queue.state": "delayed" }, value: 0 },
        { attributes: { "messaging.destination.name": "agent-tasks", "codepilot.queue.state": "failed" }, value: 2 },
      ]),
    );
    expect(first).toHaveLength(4);

    waiting = 7;
    const second = await points(METRICS.queueJobs);
    expect(second.find((p) => p.attributes["codepilot.queue.state"] === "waiting")?.value).toBe(7);
  });

  it("labels every metric with bounded names only: no task, job, or repository ids, paths, or arguments", async () => {
    const stages = instrumentStages({ PLANNING: async () => "AWAITING_PLAN_APPROVAL" }, silent, metrics);
    await stages.PLANNING!({ taskId: TASK_ID, signal: new AbortController().signal });
    await traceSandbox({ ready: async () => true, run: async () => ({ status: "PASSED", exitCode: 0, output: REPOSITORY, outputTruncated: false, durationMs: 10, limitExceeded: null, error: null }) }, silent, metrics).run(sandboxRequest());
    await traceModel(
      { model: "gemini-3.8-flash", generate: async () => ({ output: {}, problem: null, model: "gemini-3.8-flash", usage: { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } }) },
      "gemini",
      silent,
      metrics,
    ).generate({ system: TASK_ID, prompt: REPOSITORY, schema: {}, maxOutputTokens: 10, signal: new AbortController().signal });
    metrics.recordTaskOutcome("AWAITING_PLAN_APPROVAL");
    metrics.observeQueueDepth([{ name: "agent-tasks", getJobCounts: async () => ({ waiting: 0, active: 0, delayed: 0, failed: 0 }) }]);

    const all = await recorded.collect();
    expect([...all.keys()].sort()).toEqual(Object.values(METRICS).sort());
    for (const [, metricPoints] of all) {
      for (const { attributes } of metricPoints) {
        for (const [key, value] of Object.entries(attributes)) {
          expect(ALLOWED_KEYS).toContain(key);
          // Names: letters, digits, and a few separators. No slashes (paths, owner/repo), no spaces (arguments).
          expect(String(value)).toMatch(/^[A-Za-z0-9_.-]{1,64}$/);
        }
      }
    }
    const serialized = JSON.stringify([...all.values()]);
    for (const forbidden of [TASK_ID, JOB_ID, REPOSITORY, "/var/lib", "test --"]) expect(serialized).not.toContain(forbidden);
  });
});
