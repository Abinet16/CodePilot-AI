import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { SpanStatusCode } from "@opentelemetry/api";
import { Writable } from "node:stream";
import { withLogContext } from "./context";
import { createLogger } from "./logger";
import type { Telemetry } from "./tracing";
import { startTelemetry, withSpan } from "./tracing";

const TOKEN = `ghs_${"a".repeat(36)}`;
const KEY = `sk-ant-api03-${"b".repeat(40)}`;

/** A logger that writes JSON lines into memory, and the parsed lines. */
function memoryLogger() {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split("\n").filter(Boolean)) lines.push(JSON.parse(line));
      done();
    },
  });
  return { logger: createLogger({ service: "test", level: "debug", destination }), lines, raw: () => JSON.stringify(lines) };
}

describe("createLogger", () => {
  it("writes JSON lines with the service, level, time, and message", () => {
    const { logger, lines } = memoryLogger();
    logger.info({ files: 3 }, "patch committed");
    expect(lines[0]).toMatchObject({ service: "test", level: "info", msg: "patch committed", files: 3 });
    expect(new Date(lines[0]!.time as string).toString()).not.toBe("Invalid Date");
  });

  it("adds the request, job, task, and run of the surrounding work", async () => {
    const { logger, lines } = memoryLogger();
    await withLogContext({ jobId: "job-1", taskId: "task-1" }, async () => {
      await Promise.resolve();
      withLogContext({ runId: "run-7", stage: "PLANNING" }, () => logger.info("model call finished"));
      logger.info("stage done");
    });
    logger.info("outside");
    expect(lines[0]).toMatchObject({ jobId: "job-1", taskId: "task-1", runId: "run-7", stage: "PLANNING" });
    expect(lines[1]).toMatchObject({ jobId: "job-1", taskId: "task-1" });
    expect(lines[1]).not.toHaveProperty("runId");
    expect(lines[2]).not.toHaveProperty("taskId");
  });

  it("masks token-shaped secrets in messages, nested fields, and errors", () => {
    const { logger, raw } = memoryLogger();
    logger.info(`cloning with ${TOKEN}`);
    logger.warn({ result: { output: `printed ${KEY}`, list: [`Bearer ${"c".repeat(32)}`] } }, "check output");
    logger.error({ err: new Error(`request failed with ${TOKEN}`) }, "model call failed");
    expect(raw()).not.toContain(TOKEN);
    expect(raw()).not.toContain(KEY);
    expect(raw()).not.toContain("c".repeat(32));
    expect(raw()).toContain("[redacted]");
  });

  it("redacts credentials by field name, whatever their shape", () => {
    const { logger, lines } = memoryLogger();
    logger.info({ token: "short", headers: { authorization: "Basic xyz", cookie: "cp_session=abc", accept: "json" }, github: { apiKey: "k" } }, "request");
    expect(lines[0]).toMatchObject({ token: "[redacted]", headers: { authorization: "[redacted]", cookie: "[redacted]", accept: "json" }, github: { apiKey: "[redacted]" } });
  });
});

describe("tracing", () => {
  let exporter: InMemorySpanExporter;
  let telemetry: Telemetry;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    telemetry = startTelemetry({ serviceName: "test", spanProcessor: new SimpleSpanProcessor({ exporter }) });
  });

  afterEach(async () => {
    await telemetry.shutdown();
  });

  it("does nothing without an exporter endpoint", async () => {
    const disabled = startTelemetry({ serviceName: "test", env: {} });
    expect(disabled.enabled).toBe(false);
    await disabled.shutdown();
  });

  it("records nested spans with attributes and parentage", async () => {
    const result = await withSpan("stage PLANNING", { "codepilot.task.id": "task-1" }, async () =>
      withSpan("gen_ai.generate", { "gen_ai.request.model": "claude-opus-5-5" }, async (span) => {
        span.setAttribute("gen_ai.usage.output_tokens", 120);
        return "plan";
      }),
    );
    expect(result).toBe("plan");
    const [inner, outer] = exporter.getFinishedSpans();
    expect(outer!.name).toBe("stage PLANNING");
    expect(inner!.attributes).toMatchObject({ "gen_ai.request.model": "claude-opus-5-5", "gen_ai.usage.output_tokens": 120 });
    expect(inner!.spanContext().traceId).toBe(outer!.spanContext().traceId);
    expect(inner!.parentSpanContext?.spanId).toBe(outer!.spanContext().spanId);
  });

  it("marks a failed span with a masked message and rethrows the original error", async () => {
    const error = new Error(`push rejected for ${TOKEN}`);
    await expect(withSpan("git push", {}, async () => Promise.reject(error))).rejects.toBe(error);
    const [span] = exporter.getFinishedSpans();
    expect(span!.status).toEqual({ code: SpanStatusCode.ERROR, message: "push rejected for [redacted]" });
    expect(JSON.stringify(span!.events)).not.toContain(TOKEN);
  });

  it("puts the trace and span ids on log lines written inside a span", async () => {
    const { logger, lines } = memoryLogger();
    await withSpan("job", {}, async () => logger.info("inside"));
    logger.info("outside");
    const [span] = exporter.getFinishedSpans();
    expect(lines[0]).toMatchObject({ traceId: span!.spanContext().traceId, spanId: span!.spanContext().spanId });
    expect(lines[1]).not.toHaveProperty("traceId");
  });
});
