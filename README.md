# CodePilot AI

A repository-aware AI coding agent with controlled execution and human review. It takes a GitHub issue to a tested, reviewable **draft** pull request, and it never merges or deploys on its own.

```
issue → analyze repo (pinned SHA) → structured plan → [human approves] → patch in isolated workspace
      → sandboxed checks → bounded repair → [human reviews diff] → draft PR with test evidence
```



## Repository layout

```
apps/web               Next.js dashboard (Playwright end-to-end tests in apps/web/e2e)
apps/api               NestJS REST API (auth, GitHub App, webhooks, tasks)
apps/worker            BullMQ consumer that drives the agent state machine
packages/contracts     Task statuses + transitions, plan schema, queue payloads (zod)
packages/agent-core    Safety policies, analysis (filtering, project detection, symbols, chunking, context budgets), planning (prompt, output schema, plan validation, pricing), patching (prompt, output schema, edits, plan conformance, limits), branch policy
packages/github        GitHub App auth and installation-scoped REST calls (API + worker)
packages/observability Structured JSON logging with request/task context, OpenTelemetry tracing (API + worker)
packages/config        Shared tsconfig and Jest preset
services/sandbox-runner  Library the worker calls in-process to run check commands in isolated, resource-limited Docker containers
prisma/                Schema and migrations
tests/agent-evals      Benchmark fixture repositories for the evaluation harness (apps/worker/eval)
infra/docker/          Production Dockerfile (api, worker, web targets) and the image health check
deploy/                Production Compose stack, env template, and init script
docs/                  Product requirements, roadmap, architecture, data model, threat model, ADRs, evaluation results, deployment guide
```

## Documentation

| Start here | For |
| --- | --- |
| [docs/PRD.md](docs/PRD.md) | Problem, users, v1 scope, requirements, success metrics |
| [docs/DEVELOPMENT-ROADMAP.md](docs/DEVELOPMENT-ROADMAP.md) | What is done, the hardening plan, accepted risks |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System overview, module and deployment diagrams, all ADRs |
| [docs/DATABASE.md](docs/DATABASE.md) | Schema, migrations, data model |
| [docs/API-CONTRACTS.md](docs/API-CONTRACTS.md) | Endpoints and shared contracts |
| [docs/AGENT-WORKFLOW.md](docs/AGENT-WORKFLOW.md) | The pipeline and state machine |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, test coverage, trust boundaries |
| [docs/deployment.md](docs/deployment.md) | Running it in production |

## Getting started

Requirements: Node 22+, pnpm 11, Docker.

```bash
cp .env.example .env
pnpm setup              # install, generate Prisma client, build shared packages
pnpm infra:up           # PostgreSQL 16 + Redis 7, on 127.0.0.1 only
pnpm db:deploy          # apply migrations
pnpm sandbox:build      # the container image checks run in (needs Docker)
pnpm dev                # web :3000, api :4000/api, worker
```

If another project already uses port 5432 or 6379, set `POSTGRES_PORT` and `REDIS_PORT` in `.env` (for example 5434 and 6381) and use the same ports in `DATABASE_URL` and `REDIS_URL` before running `pnpm infra:up`.

Check `http://localhost:4000/api/health`, or open `http://localhost:3000` to see system status.

The **dashboard** (`/`) shows what is waiting for you (plans to approve, verified patches to review), what the agent is working on, open and merged PRs, and recent spend. **Tasks** can be filtered by status and repository; **Repositories** have their own page with index state, checks, and task activity; **Usage** charts model calls and cost by day, model, provider, and repository. Each task page shows a progress stepper with the time spent per stage, every plan and patch version, a per-file diff viewer, check output, the PR, an execution log, and every model call.

With a repository enabled, start a task at `/tasks/new`. The worker pins the default branch's head commit, indexes it, and asks the model for a structured implementation plan grounded in the code it found. The task page shows the plan, the files it touches and why, and the tokens and estimated cost of each model call. Approve the plan, or request changes and get a revised version (up to 3). Once approved, the worker implements the plan in a disposable checkout of the pinned commit, commits it on a `codepilot/…` branch, and the task page shows the commit, the files changed, and the diff.

Before tasks can be verified, build the sandbox image once (`pnpm sandbox:build`) and have a maintainer set the repository's checks under **Repositories → Checks** (detected suggestions are offered). After a patch, the worker rebuilds it in a fresh checkout, runs the install step and each check in isolated containers, and shows the results per patch version. Failing checks go back to the model for up to `MAX_REPAIR_ATTEMPTS` repairs within the approved plan. A task whose checks pass stops at `READY_FOR_REVIEW`. Review the diff and the check output, then **Open draft PR**: the worker pushes the verified patch to its `codepilot/…` branch and opens a draft pull request with the plan, files, check results, limitations, and an AI-authorship note. The PR's status (draft, open, merged, closed) stays current through webhooks and a scheduled reconciliation. The agent never merges.

Opening PRs needs the GitHub App's **Contents** and **Pull requests** permissions set to read & write, and the **Pull request** webhook event (see [docs/api/github-app-setup.md](docs/api/github-app-setup.md)).

Planning, patching, and repairs need a model provider, chosen with `MODEL_PROVIDER` in `.env`; checks need Docker. Without them, tasks fail at the corresponding stage with a clear reason.

| `MODEL_PROVIDER` | Needs | Cost | Notes |
| --- | --- | --- | --- |
| `anthropic` (default) | `ANTHROPIC_API_KEY` | Paid | Claude; separate planning and patch models and effort levels |
| `gemini` | `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com) | Free tier, rate-limited | Free-tier prompts (which include repository code) may be used by Google to improve its products |
| `ollama` | [Ollama](https://ollama.com) running locally and `ollama pull <OLLAMA_MODEL>` | Free | Nothing leaves your machine; smaller models fail validation more often, so expect more failed tasks |

Whatever the provider, model output goes through the same validation, plan contract, sandboxed checks, and human gates.

To sign in and connect repositories, create a GitHub App first: see [docs/api/github-app-setup.md](docs/api/github-app-setup.md). Without one, GitHub routes return `503` in development. Endpoints are listed in [docs/api/endpoints.md](docs/api/endpoints.md).

## Logs and traces

The API and worker write JSON log lines to stdout. Each line carries the request, job, task, run, and stage it belongs to, so `pnpm dev | grep '"taskId":"<id>"'` follows one task across both services. Secrets are masked, and prompts, code, and check output are never logged. `LOG_LEVEL` sets the level; for readable local output, pipe through `npx pino-pretty`.

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to send traces to any OpenTelemetry collector, for example Jaeger:

```bash
docker run --rm -p 16686:16686 -p 4318:4318 jaegertracing/all-in-one
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm dev   # then open http://localhost:16686
```

Each task shows as a `task.job` trace with a span per stage, model call (`gen_ai.generate`, with tokens), git command, and sandbox command. API requests appear as spans named after their route. See [ADR 0011](docs/decisions/0011-structured-logging-and-tracing.md).

The same endpoint also turns on metrics: queue depth, stage durations by stage and outcome, task outcomes, model tokens, and sandbox command durations, labelled only with bounded names (statuses, outcomes, providers), never task or repository ids ([ADR 0020](docs/decisions/0020-worker-metrics.md)). `deploy/compose.monitoring.yml` runs an OpenTelemetry Collector and Prometheus with example alert rules next to the production stack; see [docs/deployment.md](docs/deployment.md#monitoring).

## Deployment

The whole stack (PostgreSQL, Redis, migrations, API, worker, dashboard) runs from production images with one Compose command:

```bash
./deploy/init-env.sh                                               # deploy/.env with generated secrets
docker build -t codepilot/sandbox-node:22 services/sandbox-runner
docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build
```

To show the dashboard without GitHub or a model, set `NODE_ENV=development` in `deploy/.env` and load the demo data: `docker compose -f deploy/compose.yml --env-file deploy/.env run --rm api node dist/demo/seed.js --session` (in a development checkout: `pnpm build && pnpm db:seed -- --session`).

The worker mounts the Docker socket to run sandboxed checks, which is root-equivalent on the host: run it on a dedicated host or VM. Configuration, TLS, backups, upgrades, and the security checklist are in [docs/deployment.md](docs/deployment.md); changes are in [CHANGELOG.md](CHANGELOG.md).

## Quality gates

```bash
pnpm lint
pnpm typecheck
pnpm test               # unit tests (no infrastructure needed)
pnpm test:integration   # needs PostgreSQL from `pnpm infra:up`; container tests also need `pnpm sandbox:build`
pnpm --filter @codepilot/web test:e2e   # builds the web app and runs Playwright against a fixture API (ports 3100/4100)
pnpm --filter @codepilot/api openapi    # regenerate docs/api/openapi.json after a contract or route change (unit tests fail on drift)
```

The first end-to-end run needs a browser: `pnpm --filter @codepilot/web exec playwright install chromium`.

CI (`.github/workflows/ci.yml`) runs all of the above, plus a schema-drift check, `pnpm audit`, a build and Trivy scan of the four images (api, worker, web, sandbox; not pushed; fails on fixable HIGH/CRITICAL vulnerabilities), a deployment smoke test of the Compose stack (`infra/ci/smoke.sh`), and checks of the monitoring configuration. See [docs/deployment.md](docs/deployment.md#ci-checks-for-the-deployment).

## Evaluation

`pnpm eval` runs a ten-case benchmark through the real pipeline stages (fake GitHub, local fixture repositories, the Docker sandbox) and reports success, safety, tokens, cost, and latency per model:

```bash
pnpm eval --target ollama:qwen2.5-coder:1.5b   # free, local; needs PostgreSQL and the sandbox image
pnpm eval --verify --sandbox                   # dataset integrity only, no model
```

See [docs/evaluation/README.md](docs/evaluation/README.md) for the method, metrics, and the committed results, and [ADR 0013](docs/decisions/0013-agent-evaluation.md).

## Safety principles

- Repository access comes only from GitHub, checked with the user's own token at sign-in. Webhooks can revoke access but never grant it.
- The model never chooses shell commands or raw file paths unchecked. It picks a **command profile id**, and every proposed path is normalized and symlink-checked against the workspace.
- Secrets, `.git`, and CI workflow files are not writable by the agent.
- Queue jobs carry identifiers only. Credentials are minted on demand and never persisted.
- Repository analysis never executes repository code. Clones are shallow, pinned to one SHA, hardened against hooks and symlinks, and deleted afterwards. Secret files are never opened.
- Every state transition is a compare-and-set with an audit event; retries resume rather than duplicate.
- Repository text, issues, and reviewer notes reach the model fenced as untrusted data. Its plan is schema-checked and path-checked against the pinned commit, and a human approves it before any code is written. Every model call is recorded with its tokens and cost, and bounded by a per-task budget.
- Draft PRs only. Unexecuted tests are never reported as passing.

See [docs/architecture/overview.md](docs/architecture/overview.md), [docs/security/threat-model.md](docs/security/threat-model.md), and the tests behind each threat in [docs/security/test-coverage.md](docs/security/test-coverage.md).
