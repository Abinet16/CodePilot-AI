# Changelog

All notable changes to CodePilot AI. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased] — draft for 1.0.0

Nothing here is released yet. Tagging `v1.0.0` (which builds and publishes the images, see [docs/deployment.md](docs/deployment.md#releases)) is a maintainer decision.

### Deployment and release readiness

- Production images for the API, worker, and web dashboard from one multi-stage Dockerfile (`infra/docker/Dockerfile`): lockfile-only installs, production dependencies only, Prisma client generated in the image, non-root user, `tini` as init, and built-in `HEALTHCHECK`s.
- `deploy/compose.yml`: PostgreSQL, Redis, a one-shot `migrate` service (`prisma migrate deploy`) that the API and worker wait for, then API, worker, and web, with health-gated start order, restart policies, resource limits, read-only root filesystems, and log rotation. PostgreSQL and Redis are not published; Redis requires a password.
- `deploy/init-env.sh` writes `deploy/.env` with generated database and Redis passwords and the host-specific worker settings.
- API: `GET /api/health/live` (liveness) next to `GET /api/health` (readiness: PostgreSQL and Redis); traces are flushed on `SIGTERM`.
- Worker: `GET /health` and `/health/live` on `WORKER_HEALTH_PORT` (loopback); on `SIGTERM` it stops taking jobs, gives running jobs `WORKER_SHUTDOWN_TIMEOUT_SECONDS` to finish, and leaves unfinished ones to BullMQ redelivery.
- Demo data: `pnpm db:seed` (or `node dist/demo/seed.js` in the API image) loads a demo repository with tasks awaiting plan approval, ready for review after a repair, with a draft PR, failed checks, queued, and cancelled. Idempotent; refuses `NODE_ENV=production` without `--force`.
- CI builds all three images on every pull request (not pushed); a tag workflow publishes them to GitHub Container Registry with `GITHUB_TOKEN`.
- [docs/deployment.md](docs/deployment.md) and [ADR 0015](docs/decisions/0015-deployment.md).

### Observability (task 1)

- Structured JSON logs from the API and worker with request, job, task, run, and stage context; secrets masked; prompts, code, and check output never logged.
- OpenTelemetry tracing over OTLP/HTTP (`OTEL_EXPORTER_OTLP_ENDPOINT`): a trace per task job with spans per stage, model call, git command, and sandbox command; a span per API request. ([ADR 0011](docs/decisions/0011-structured-logging-and-tracing.md))

### Model providers and dependency upgrades (task 0)

- Planning, patches, and repairs run on Claude (default), Gemini, or a local Ollama model, chosen with `MODEL_PROVIDER`, behind the same validation and human gates. Gemini models are priced; local usage is recorded at no cost. ([ADR 0009](docs/decisions/0009-pluggable-model-providers.md))
- zod 4 and dependency overrides for published advisories; `pnpm audit --prod` in CI. ([ADR 0002](docs/decisions/0002-toolchain-versions.md))

### Developer dashboard (week 8)

- Dashboard of the review queue, activity, pull requests, and spend; filterable, paged task list with PR links and cost per task; repository pages with index state, checks, issues, and tasks; a usage page by day, model, provider, and repository.
- Task page with a progress stepper and time per stage, plan and patch versions, a per-file diff viewer, check output, the PR, an execution log, and every model call.
- Loading, error, and not-found states; Playwright end-to-end tests against a fixture API in CI. ([ADR 0010](docs/decisions/0010-developer-dashboard.md))

### Pull requests (week 7)

- A reviewer opens a draft PR for the verified patch: the worker pushes the task branch and opens the PR idempotently, with the plan, files, check evidence, limitations, and an AI-authorship note; untrusted text is neutralized for Markdown.
- PR state follows GitHub through webhooks (late deliveries ignored) and scheduled reconciliation. The agent never merges. ([ADR 0008](docs/decisions/0008-pull-request-integration.md))

### Sandboxed checks and bounded repair (week 6)

- Maintainers configure an install step and checks per repository (with suggestions from `package.json`); every change is audited.
- Checks run in disposable containers: no network (except the install step), non-root, read-only root, all capabilities dropped, memory, CPU, pids, and time limits. Output is bounded, stripped of escapes, and secret-masked.
- Failing checks go back to the model for up to `MAX_REPAIR_ATTEMPTS` repairs confined to the approved plan. ([ADR 0007](docs/decisions/0007-sandboxed-checks-and-bounded-repair.md))

### Patch generation (week 5)

- After plan approval the worker implements the plan in a disposable checkout of the pinned commit with exact find/replace edits, checks the result against the plan and size limits, and commits it on a `codepilot/…` branch. Patch attempts are versioned; the task page shows the diff. ([ADR 0006](docs/decisions/0006-patch-generation-and-git-workflow.md))

### Structured planning and orchestration (week 4)

- The model returns a structured implementation plan grounded in retrieved code; planned paths are checked against policy and the pinned commit. Reviewers approve plans or request changes (up to 3 revisions).
- Agent runs, token usage, estimated cost, and a per-task token budget; stage timeouts, transient-error retries, and cancellation of running jobs. ([ADR 0005](docs/decisions/0005-structured-planning-and-orchestration.md))

### Tasks and repository analysis (week 3)

- Create tasks from issues or descriptions; the worker pins the default branch's head commit, indexes it (file filtering, project detection, symbols, chunks, full-text search), and builds a bounded context package. ([ADR 0004](docs/decisions/0004-repository-analysis-and-retrieval.md))

### GitHub App, sign-in, and repository access (week 2)

- Sign in with GitHub; opaque, revocable sessions stored as hashes; repository access derived from GitHub permissions at login; installation and repository webhooks with signature checks and delivery deduplication. ([ADR 0003](docs/decisions/0003-github-derived-access-and-opaque-sessions.md))

### Foundation (week 1)

- pnpm monorepo with the Next.js dashboard, NestJS API, BullMQ worker, shared contracts, PostgreSQL schema and migrations, the explicit task state machine, and CI. ([ADR 0001](docs/decisions/0001-modular-monolith-and-explicit-state-machine.md), [ADR 0002](docs/decisions/0002-toolchain-versions.md))
