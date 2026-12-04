import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { defaultMetricReader, getMeter, startInMemoryMetrics } from "./metrics";
import { startTelemetry } from "./tracing";

describe("metrics", () => {
  it("records counters and histograms that an in-memory reader collects", async () => {
    const recorded = startInMemoryMetrics();
    try {
      const meter = getMeter();
      meter.createCounter("codepilot.test.events").add(2, { outcome: "ok" });
      const histogram = meter.createHistogram("codepilot.test.duration", { unit: "s" });
      histogram.record(1.5, { stage: "PLANNING" });
      histogram.record(0.5, { stage: "PLANNING" });

      const collected = await recorded.collect();
      expect(collected.get("codepilot.test.events")).toEqual([{ attributes: { outcome: "ok" }, value: 2 }]);
      expect(collected.get("codepilot.test.duration")).toEqual([{ attributes: { stage: "PLANNING" }, value: 2, count: 2 }]);
    } finally {
      await recorded.shutdown();
    }
  });

  it("stays off without an OTLP endpoint, and when OTEL_METRICS_EXPORTER is none", () => {
    expect(defaultMetricReader({})).toBeNull();
    expect(defaultMetricReader({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318", OTEL_METRICS_EXPORTER: "none" })).toBeNull();
    const telemetry = startTelemetry({ serviceName: "test", env: {} });
    expect(telemetry).toMatchObject({ enabled: false, metricsEnabled: false });
  });

  it("does not start metrics when a test passes only a span processor", async () => {
    const { InMemorySpanExporter, SimpleSpanProcessor } = await import("@opentelemetry/sdk-trace");
    const telemetry = startTelemetry({
      serviceName: "test",
      spanProcessor: new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() }),
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9" },
    });
    try {
      expect(telemetry).toMatchObject({ enabled: true, metricsEnabled: false });
    } finally {
      await telemetry.shutdown();
    }
  });

  it("exports metrics over OTLP/HTTP to the configured collector endpoint on shutdown", async () => {
    const received: Array<{ path: string; body: Buffer }> = [];
    const collector = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push({ path: req.url ?? "", body: Buffer.concat(chunks) });
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    const { port } = collector.address() as AddressInfo;

    const previous = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${port}`;
    try {
      const telemetry = startTelemetry({ serviceName: "codepilot-metrics-test" });
      expect(telemetry).toMatchObject({ enabled: true, metricsEnabled: true });
      getMeter().createCounter("codepilot.test.exported").add(1, { stage: "ANALYZING" });
      // Shutdown flushes the periodic reader (and the span batch) to the collector.
      await telemetry.shutdown();
    } finally {
      if (previous === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previous;
      collector.close();
    }

    const metricsRequests = received.filter((r) => r.path === "/v1/metrics");
    expect(metricsRequests).toHaveLength(1);
    const payload = metricsRequests[0]!.body.toString("latin1");
    expect(payload).toContain("codepilot-metrics-test");
    expect(payload).toContain("codepilot.test.exported");
    expect(payload).toContain("ANALYZING");
  });
});
