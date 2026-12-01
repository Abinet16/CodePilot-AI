import type { Attributes, Span } from "@opentelemetry/api";
import { SpanStatusCode, context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import { BatchSpanProcessor, InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { maskSecrets } from "@codepilot/agent-core";

const TRACER = "codepilot";

export interface TelemetryConfig {
  serviceName: string;
  serviceVersion?: string;
  /**
   * Where spans go. Defaults to OTLP over HTTP when OTEL_EXPORTER_OTLP_ENDPOINT
   * (or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) is set; with neither, no SDK is
   * started and every span is a no-op. Tests pass an in-memory processor.
   */
  spanProcessor?: SpanProcessor;
  env?: NodeJS.ProcessEnv;
}

export interface Telemetry {
  /** True when spans are recorded and exported. */
  enabled: boolean;
  /** Flushes pending spans; call on shutdown. */
  shutdown(): Promise<void>;
}

/**
 * Starts OpenTelemetry tracing for a process, compatible with any OTLP
 * collector (Jaeger, Grafana Tempo, Honeycomb, ...). Call once, before the
 * work it should trace. Without an endpoint it does nothing, so local
 * development and tests pay no cost.
 */
export function startTelemetry(config: TelemetryConfig): Telemetry {
  const env = config.env ?? process.env;
  const endpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const processor = config.spanProcessor ?? (endpoint ? new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }) : null);
  if (!processor) return { enabled: false, shutdown: async () => undefined };

  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      "service.name": config.serviceName,
      ...(config.serviceVersion ? { "service.version": config.serviceVersion } : {}),
    }),
    spanProcessors: [processor],
  });
  trace.setGlobalTracerProvider(provider);
  return {
    enabled: true,
    shutdown: async () => {
      await provider.shutdown();
      trace.disable();
      context.disable();
    },
  };
}

/** Records spans in memory, for tests that assert on what was traced. */
export function startInMemoryTelemetry(serviceName = "test"): Telemetry & { spans(): ReadableSpan[] } {
  const exporter = new InMemorySpanExporter();
  const telemetry = startTelemetry({ serviceName, spanProcessor: new SimpleSpanProcessor({ exporter }) });
  return { ...telemetry, spans: () => exporter.getFinishedSpans() };
}

/**
 * Runs `fn` inside a span. The span is active for everything `fn` awaits, so
 * nested spans and log lines join it. A thrown error marks the span failed,
 * with its message masked for secrets, and is rethrown unchanged.
 * Attributes must be identifiers and counts, never prompts, code, or tokens.
 */
export async function withSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T>): Promise<T> {
  return trace.getTracer(TRACER).startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn(span);
      return result;
    } catch (err) {
      const message = maskSecrets(err instanceof Error ? err.message : String(err));
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      span.recordException({ name: err instanceof Error ? err.name : "Error", message });
      throw err;
    } finally {
      span.end();
    }
  });
}
