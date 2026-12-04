# ADR 0020: Worker metrics and their cardinality rules

- Status: Accepted
- Date: 2026-12-04
- Follows up: [ADR 0011](0011-structured-logging-and-tracing.md), whose "metrics are not emitted yet" consequence this replaces

## Context

ADR 0011 left metrics for later: stage durations and token counts were on spans and log lines, and nothing reported queue depth at all. Operators need a few numbers that alerting can use without a trace backend: is a worker running, is the queue backing up, which stage is failing, how many tokens are being spent. The roadmap item D2-I asks for those over OTLP, with no task content in labels.

Metrics differ from spans in one way that matters here: every distinct combination of attribute values is a time series that lives in the backend for its retention period. A task id, repository name, or path as an attribute creates a series per task, which is a cost problem for the operator and a confidentiality problem (repository names are private), and no alert needs them.

## Decision

1. **The same package and switch as traces.** `@codepilot/observability` starts an OpenTelemetry `MeterProvider` (`@opentelemetry/sdk-metrics` 3.1, OTLP/HTTP exporter 0.301, the same line as the trace SDK) inside `startTelemetry()`, only when `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`) is set and `OTEL_METRICS_EXPORTER` is not `none`. Metrics are pushed every `OTEL_METRIC_EXPORT_INTERVAL` ms (default 60 000) with cumulative temporality, and flushed on shutdown. Without an endpoint every instrument is a no-op. The resource carries `service.name` and `service.instance.id` (the host name, which is the container id in Docker), so replicas' counters stay separate series.
2. **Worker instruments** (`apps/worker/src/metrics.ts`), all on the `codepilot` meter:

   | Name | Type | Unit | Attributes |
   | --- | --- | --- | --- |
   | `codepilot.queue.jobs` | observable gauge, read at each export | `{job}` | `messaging.destination.name` (the queue), `codepilot.queue.state` (`waiting`, `active`, `delayed`, `failed`) |
   | `codepilot.stage.duration` | histogram | `s` | `codepilot.stage` (the task status the stage handles), `codepilot.stage.outcome` (`ok`, `error`, `timeout`, `aborted`) |
   | `codepilot.task.outcomes` | counter | `{job}` | `codepilot.task.outcome` (the status the job stopped at, `superseded`, or `job_failed` for a failed attempt) |
   | `codepilot.model.tokens` | counter | `{token}` | `gen_ai.system`, `gen_ai.request.model` (the configured model, not the response's dated variant), `gen_ai.token.type` (`input`, `output`, `cache_read`, `cache_creation`) |
   | `codepilot.sandbox.run.duration` | histogram | `s` | `codepilot.sandbox.executable` (allowlisted by the command policy), `codepilot.sandbox.network` (`none`, `bridge`), `codepilot.sandbox.status` |

   Duration histograms share explicit buckets from 0.1 s to 1 h, since stages run from milliseconds to their timeouts. A queue that does not answer within 2 s is left out of that export (its series goes stale) rather than reported as zero.
3. **Cardinality and confidentiality rules for every metric attribute**, enforced by a unit test (`apps/worker/src/metrics.spec.ts`):
   - Values come from a closed set: enum values (statuses, outcomes, queue states, token types), configuration (provider, configured model, queue name), or a policy allowlist (sandbox executables).
   - Never a task, job, run, user, installation, or repository id or name, never a path, branch, prompt, command line, error message, or anything from a repository. Those stay on spans and log lines, which are per event and already masked (ADR 0011).
   - A new attribute needs the same argument in review: what bounds its values, and which alert or question needs it.
4. **API request metrics come from traces, not new instruments.** The API already emits one server span per request with `http.route` and `http.response.status_code`, marking 5xx as errors. The example collector configuration derives request rate, error rate, and latency from them with the `spanmetrics` connector (dimensions: route template and status code only). No metrics code was added to the API.
5. **Monitoring examples, not a monitoring product.** `infra/monitoring/` holds an example collector configuration (OTLP in; Prometheus exporter for metrics; debug exporter and spanmetrics for traces), a Prometheus scrape configuration, alert rules with `promtool` unit tests, and `deploy/compose.monitoring.yml` to run both next to the stack. Alerts use only metrics that exist: the collector scrape (`up`), the worker's queue gauge disappearing (worker down), a waiting queue that keeps growing, stage failure or timeout rate, and the API 5xx rate from span metrics.

## Consequences

- Operators get queue, stage, token, and sandbox numbers in any OTLP backend, and working alerts with Prometheus, without changing the default deployment: the stack runs exactly as before without a collector.
- Spans remain the place for per-task detail; metrics answer "how many" and "how long" in aggregate. A slow task is found through its trace or logs, not a metric.
- "Worker down" is inferred from the queue gauge going stale for 5 minutes (the collector's `metric_expiration`), so it also fires when every worker has lost Redis. That is intended: in both cases no task is processed.
- The queue gauge is read by every worker, so dashboards and alerts take `max` per queue, not `sum`.
- The web app is still not instrumented (ADR 0011); its requests reach the API, whose spans cover them.
