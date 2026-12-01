# ADR 0011: Structured logging and OpenTelemetry tracing

- Status: Accepted
- Date: 2026-12-01

## Context

Until now the API used Nest's text logger and the worker wrote `console.log` lines. Neither could answer the questions an operator has when a task misbehaves:

- Which request or job is this line from?
- What did the agent do in each stage, and how long did each stage take?
- How long did the model call take and how many tokens did it use?
- Did the sandbox command fail or time out?

The task history in the database records outcomes, not timing or the path through the code. The brief also calls for structured logging and OpenTelemetry-compatible instrumentation.

## Decision

1. **One shared package, `@codepilot/observability`,** used by the API and the worker. Nothing else configures logging or tracing.
2. **Logs are JSON lines from `pino`.**
   - Every line carries the `service`, an ISO `time`, a `level`, and a `msg`.
   - It also carries whatever identifiers the surrounding work has set: `requestId`, `jobId`, `taskId`, `runId`, `stage`. These come from an `AsyncLocalStorage` context set once at the edge (`withLogContext`), so code deep in a stage logs them without passing them around.
   - Inside a span, a line also carries `traceId` and `spanId`, so logs and traces join.
   - `LOG_LEVEL` sets the level. There is no pretty printer in the app; pipe the output through `pino-pretty` locally if you want one.
3. **Secrets are kept out of logs in two independent ways.**
   - Fields named like credentials (`authorization`, `cookie`, `token`, `apiKey`, `password`, `secret`, `privateKey`, also in headers and one level deep) are replaced with `[redacted]`.
   - Every string in a log call, whether the message, a nested field, or an error's message or stack, goes through the same `maskSecrets` patterns as the audit log, so a token is masked whatever key it hides under.
   - Request logs record the path, never the query string, because the OAuth callback carries its `code` and `state` there.
   - Prompts, model answers, file contents, and sandbox output are never logged. Model calls log the model, token counts, and outcome; sandbox commands log the executable, status, exit code, and duration.
4. **Spans use the OpenTelemetry API, and the SDK is optional.**
   - Code creates spans with `withSpan(name, attributes, fn)`, which makes the span active for everything `fn` awaits. A thrown error marks the span failed with a masked message and is rethrown unchanged.
   - The SDK (`@opentelemetry/sdk-trace` 3.1, OTLP/HTTP exporter) starts only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and then exports to any OTLP collector. Otherwise every span is a no-op and costs nothing.
   - Span coverage:
     - API: one server span per request, named after the route (`GET /api/tasks/:id`).
     - Worker: `task.job` per queue job, then `stage <STATUS>` per stage.
     - Inside stages: `gen_ai.generate` per model call (OpenTelemetry GenAI attribute names: `gen_ai.system`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.*`), `git <command>` (the command name, never its arguments, which carry URLs and paths), and `sandbox.run`.
   - Reconciliation runs as `pull_requests.reconcile`.
5. **No auto-instrumentation.** Automatic HTTP, Prisma, and Redis instrumentation needs require-time hooks and many more dependencies. The spans above are the ones an operator reads. Database and Redis spans can be added later with their official instrumentations if they earn their place.
6. **Request ids.** The API accepts an incoming `x-request-id` if it is 8–128 plain characters, otherwise generates a UUID, and always echoes it, so a user can quote it in a bug report.
7. **`no-console` is an ESLint error** in the API, worker, shared packages, and sandbox runner (tests excepted), so unstructured logging cannot creep back.

## Consequences

- Locally, logs are less pleasant to read by eye than plain text. The trade is that every line can be filtered by task, job, request, or trace in any log backend.
- `@opentelemetry/api` 1.10 and SDK 3.1 must move together. The 2.x SDK packages declare `api <1.10`, so mixing lines produces peer warnings and duplicated globals. The observability package re-exports the API pieces apps need, so there is one copy.
- The OTLP exporter loads its transport with a dynamic `import()`. Jest only allows that with `--experimental-vm-modules`, which is why the observability package's tests run with it. A plain-Node check confirmed the export path outside Jest.
- Metrics (queue depth, stage durations as histograms, token totals) are not emitted yet. Durations and token counts are already on spans and log lines, so a backend can derive them. A metrics pipeline can be added on the same package.
- The web app (Next.js) is not instrumented. Its server calls go to the API, whose request spans and logs cover them.
