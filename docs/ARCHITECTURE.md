# Architecture

CodePilot AI is a NestJS **modular monolith API**, a **BullMQ worker** that runs the agent pipeline, and a **Next.js dashboard**, sharing PostgreSQL and Redis. The worker runs repository code only in disposable sandbox containers, which it starts on the host Docker daemon through the in-process `@codepilot/sandbox-runner` library.

This page is an index. The canonical documents:

| Topic | Document |
| --- | --- |
| System overview, component boundaries, and each pipeline stage | [architecture/overview.md](architecture/overview.md) |
| NestJS modules, worker stages, workspace packages, Next.js routes, dependency rules | [architecture/modules.md](architecture/modules.md) |
| Containers, networks, ports, secret holders, trust boundaries | [architecture/deployment-topology.md](architecture/deployment-topology.md) |
| Task state machine | [architecture/state-machine.md](architecture/state-machine.md) |
| Data model | [DATABASE.md](DATABASE.md) |
| API contracts | [API-CONTRACTS.md](API-CONTRACTS.md) |
| Agent workflow | [AGENT-WORKFLOW.md](AGENT-WORKFLOW.md) |
| Security architecture | [SECURITY.md](SECURITY.md) |
| Operating a deployment | [deployment.md](deployment.md) |
| Product requirements and plan | [PRD.md](PRD.md), [DEVELOPMENT-ROADMAP.md](DEVELOPMENT-ROADMAP.md) |

## Monorepo layout

```
apps/web                 Next.js 15 dashboard (App Router, Ant Design 6, Tailwind 4)
apps/api                 NestJS REST API: auth, GitHub App, webhooks, repositories, tasks, dashboard
apps/worker              BullMQ consumer: the agent pipeline, model adapters, git, PR reconciliation
packages/contracts       Shared types and Zod schemas: task statuses and transitions, plans, queue payloads, API shapes
packages/agent-core      Policies (path, command, branch, repair), analysis, prompts, output schemas, validation, pricing
packages/github          GitHub App JWT, installation tokens, installation-scoped REST
packages/observability   Structured logging and OpenTelemetry tracing
packages/config          Shared tsconfig and Jest preset
services/sandbox-runner  Library used by the worker: runs one command in a hardened Docker container
prisma/                  Schema and migrations
infra/docker/            Production Dockerfile and health-check script
deploy/                  Production Compose stack and env setup
tests/agent-evals/       Evaluation benchmark cases
```

## Architecture decision records

| ADR | Decision |
| --- | --- |
| [0001](decisions/0001-modular-monolith-and-explicit-state-machine.md) | Modular monolith, separate worker, explicit state machine |
| [0002](decisions/0002-toolchain-versions.md) | Pin to stable toolchain lines |
| [0003](decisions/0003-github-derived-access-and-opaque-sessions.md) | GitHub-derived access and opaque sessions |
| [0004](decisions/0004-repository-analysis-and-retrieval.md) | Repository analysis and retrieval |
| [0005](decisions/0005-structured-planning-and-orchestration.md) | Structured planning and orchestration |
| [0006](decisions/0006-patch-generation-and-git-workflow.md) | Patch generation and git workflow |
| [0007](decisions/0007-sandboxed-checks-and-bounded-repair.md) | Sandboxed checks and bounded repair |
| [0008](decisions/0008-pull-request-integration.md) | Pull request integration |
| [0009](decisions/0009-pluggable-model-providers.md) | Pluggable model providers |
| [0010](decisions/0010-developer-dashboard.md) | The developer dashboard |
| [0011](decisions/0011-structured-logging-and-tracing.md) | Structured logging and OpenTelemetry tracing |
| [0012](decisions/0012-security-and-failure-testing.md) | Security and failure testing |
| [0013](decisions/0013-agent-evaluation.md) | Agent evaluation benchmark |
| [0014](decisions/0014-ui-ant-design-and-tailwind.md) | Ant Design and Tailwind CSS |
| [0015](decisions/0015-deployment.md) | Container images and single-host deployment |
| [0016](decisions/0016-frontend-data-fetching.md) | Frontend data fetching, mutations, and form validation |
| [0017](decisions/0017-bounded-read-only-tool-calling.md) | Bounded, read-only tool calling for the agent |
| [0018](decisions/0018-credentials-at-rest.md) | Credentials at rest |
| [0019](decisions/0019-api-error-format-and-rate-limiting.md) | API error format and rate limiting |
| [0020](decisions/0020-worker-metrics.md) | Worker metrics and their cardinality rules |
| [0021](decisions/0021-issue-import-and-user-settings-scope.md) | Issue import in the API, user settings scope, and the OpenAPI document |

Architectural changes (module boundaries, shared contracts, schema, state machine, security policies) are reviewed by the System Architect before they are adopted, and recorded as a new ADR when they change a decision above.
