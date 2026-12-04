import type { Attributes, Meter } from "@opentelemetry/api";
import { metrics } from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import type { Resource } from "@opentelemetry/resources";
import type { IMetricReader, ResourceMetrics } from "@opentelemetry/sdk-metrics";
import { MeterProvider, MetricReader, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";

const METER = "codepilot";
const DEFAULT_EXPORT_INTERVAL_MS = 60_000;

/**
 * The meter every CodePilot instrument is created on. Before a meter provider
 * is started it is a no-op meter, and instruments created on it stay no-ops,
 * so create instruments after startTelemetry().
 */
export function getMeter(): Meter {
  return metrics.getMeter(METER);
}

/**
 * The metric reader startTelemetry() uses when none is given: OTLP over HTTP,
 * pushed every OTEL_METRIC_EXPORT_INTERVAL milliseconds (default 60 s), when
 * OTEL_EXPORTER_OTLP_ENDPOINT or OTEL_EXPORTER_OTLP_METRICS_ENDPOINT is set and
 * OTEL_METRICS_EXPORTER is not "none". Null otherwise: metrics stay off.
 */
export function defaultMetricReader(env: NodeJS.ProcessEnv): IMetricReader | null {
  const endpoint = env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint || env.OTEL_METRICS_EXPORTER === "none") return null;
  const interval = Number(env.OTEL_METRIC_EXPORT_INTERVAL);
  const exportIntervalMillis = Number.isInteger(interval) && interval >= 1_000 ? interval : DEFAULT_EXPORT_INTERVAL_MS;
  return new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter(),
    exportIntervalMillis,
    // The export of one interval must end before the next begins.
    exportTimeoutMillis: Math.min(30_000, exportIntervalMillis),
  });
}

/** Starts a global meter provider with one reader. Returns its shutdown, which also resets the global. */
export function startMeterProvider(resource: Resource, reader: IMetricReader): () => Promise<void> {
  const provider = new MeterProvider({ resource, readers: [reader] });
  metrics.setGlobalMeterProvider(provider);
  return async () => {
    await provider.shutdown();
    metrics.disable();
  };
}

/** A reader that only reports when asked: what tests use to read recorded metrics. */
class OnDemandMetricReader extends MetricReader {
  protected override async onShutdown(): Promise<void> {}
  protected override async onForceFlush(): Promise<void> {}
}

export interface RecordedPoint {
  attributes: Attributes;
  /** A counter's or gauge's value, or a histogram's sum. */
  value: number;
  /** Histograms only: how many values were recorded. */
  count?: number;
}

export interface InMemoryMetrics {
  /** Collects everything recorded so far, by metric name. */
  collect(): Promise<Map<string, RecordedPoint[]>>;
  shutdown(): Promise<void>;
}

/**
 * Records metrics in memory, for tests that assert on what was measured.
 * Instruments must be created after this is called (see getMeter()).
 */
export function startInMemoryMetrics(resource?: Resource): InMemoryMetrics {
  const reader = new OnDemandMetricReader();
  const provider = new MeterProvider({ ...(resource ? { resource } : {}), readers: [reader] });
  metrics.setGlobalMeterProvider(provider);
  return {
    collect: async () => flatten((await reader.collect()).resourceMetrics),
    shutdown: async () => {
      await provider.shutdown();
      metrics.disable();
    },
  };
}

function flatten(resourceMetrics: ResourceMetrics): Map<string, RecordedPoint[]> {
  const byName = new Map<string, RecordedPoint[]>();
  for (const scope of resourceMetrics.scopeMetrics) {
    for (const metric of scope.metrics) {
      const points: RecordedPoint[] = (metric.dataPoints as Array<{ attributes: Attributes; value: unknown }>).map((point) => {
        const value = point.value;
        if (typeof value === "number") return { attributes: point.attributes, value };
        const histogram = value as { sum?: number; count: number };
        return { attributes: point.attributes, value: histogram.sum ?? 0, count: histogram.count };
      });
      byName.set(metric.descriptor.name, [...(byName.get(metric.descriptor.name) ?? []), ...points]);
    }
  }
  return byName;
}
