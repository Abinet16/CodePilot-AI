import { Writable } from "node:stream";
import { createLogger, startInMemoryTelemetry } from "@codepilot/observability";
import type { SandboxRunRequest } from "@codepilot/sandbox-runner";
import { instrumentStages, traceModel, traceSandbox } from "./instrumentation";
import type { ModelRequest, StructuredModel } from "./model/structured-model";
import { runGit } from "./git/git";

function memoryLogger() {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split("\n").filter(Boolean)) lines.push(JSON.parse(line));
      done();
    },
  });
  return { log: createLogger({ service: "worker", level: "debug", destination }), lines };
}

const usage = { inputTokens: 900, outputTokens: 120, cacheCreationInputTokens: 0, cacheReadInputTokens: 100 };
const SECRET_PROMPT = "export const apiKey = 'live-value-from-the-repository'";

describe("worker instrumentation", () => {
  let telemetry: ReturnType<typeof startInMemoryTelemetry>;
  beforeEach(() => {
    telemetry = startInMemoryTelemetry();
  });
  afterEach(async () => {
    await telemetry.shutdown();
  });

  it("wraps each stage in a span and logs its start, end, and next status with the task and stage", async () => {
    const { log, lines } = memoryLogger();
    const stages = instrumentStages({ PLANNING: async () => "AWAITING_PLAN_APPROVAL" }, log);
    const next = await stages.PLANNING!({ taskId: "task-1", signal: new AbortController().signal });

    expect(next).toBe("AWAITING_PLAN_APPROVAL");
    const [span] = telemetry.spans();
    expect(span).toMatchObject({ name: "stage PLANNING", attributes: { "codepilot.task.id": "task-1", "codepilot.stage": "PLANNING", "codepilot.stage.next": "AWAITING_PLAN_APPROVAL" } });
    expect(lines.map((l) => l.msg)).toEqual(["stage started", "stage finished"]);
    expect(lines[1]).toMatchObject({ taskId: "task-1", stage: "PLANNING", next: "AWAITING_PLAN_APPROVAL", traceId: span!.spanContext().traceId });
  });

  it("logs a stage that throws and marks its span failed", async () => {
    const { log, lines } = memoryLogger();
    const stages = instrumentStages({ ANALYZING: async () => Promise.reject(new Error("clone failed")) }, log);
    await expect(stages.ANALYZING!({ taskId: "task-2", signal: new AbortController().signal })).rejects.toThrow("clone failed");
    expect(telemetry.spans()[0]!.status.code).toBe(2);
    expect(lines.at(-1)).toMatchObject({ level: "warn", msg: "stage did not finish", err: { message: "clone failed" } });
  });

  it("records model calls with GenAI attributes and never the prompt or answer", async () => {
    const { log, lines } = memoryLogger();
    const inner: StructuredModel = {
      model: "claude-opus-5-5",
      generate: async () => ({ output: { plan: SECRET_PROMPT }, problem: null, model: "claude-opus-5-5", usage }),
    };
    const request: ModelRequest = { system: "sys", prompt: SECRET_PROMPT, schema: {}, maxOutputTokens: 8_000, signal: new AbortController().signal };
    await traceModel(inner, "anthropic", log).generate(request);

    const [span] = telemetry.spans();
    expect(span!.name).toBe("gen_ai.generate");
    expect(span!.attributes).toMatchObject({
      "gen_ai.system": "anthropic",
      "gen_ai.request.model": "claude-opus-5-5",
      "gen_ai.usage.input_tokens": 1_000,
      "gen_ai.usage.output_tokens": 120,
    });
    expect(lines[0]).toMatchObject({ msg: "model call finished", provider: "anthropic", inputTokens: 900, cachedInputTokens: 100, outputTokens: 120, validJson: true });
    expect(JSON.stringify([span!.attributes, lines])).not.toContain("live-value-from-the-repository");
  });

  it("records sandbox commands with their outcome but not their output", async () => {
    const { log, lines } = memoryLogger();
    const sandbox = traceSandbox(
      {
        ready: async () => true,
        run: async () => ({ status: "FAILED", exitCode: 1, output: "expected 4, received 3", outputTruncated: false, durationMs: 1_200, limitExceeded: null, error: null }),
      },
      log,
    );
    const request: SandboxRunRequest = {
      image: "codepilot/sandbox-node:22",
      workspaceDir: "/work/repo",
      cacheDir: "/work/cache",
      executable: "pnpm",
      args: ["test"],
      timeoutMs: 60_000,
      network: "none",
      limits: { memoryMb: 512, cpus: 1, pids: 64, tmpfsMb: 64 },
      maxOutputBytes: 4_096,
    };
    await sandbox.run(request);
    expect(telemetry.spans()[0]!.attributes).toMatchObject({ "codepilot.sandbox.executable": "pnpm", "codepilot.sandbox.status": "FAILED", "process.exit.code": 1 });
    expect(lines[0]).toMatchObject({ level: "warn", msg: "sandbox command finished", exitCode: 1 });
    expect(JSON.stringify(lines)).not.toContain("expected 4");
  });

  it("traces git commands by name only, never their arguments", async () => {
    await runGit("version", ["--version"], { PATH: process.env.PATH }, 10_000);
    const [span] = telemetry.spans();
    expect(span).toMatchObject({ name: "git version", attributes: { "codepilot.git.command": "version" } });
  });
});
