# Modules and dependencies

How the code is divided and which part may depend on which. Every edge below is taken from the code: `apps/api/src/**/*.module.ts` for the NestJS modules, `apps/worker/src/main.ts` and the stage files' imports for the worker, `package.json` workspace dependencies for the packages, and `apps/web/src` for the dashboard. When one of those changes, change this page in the same pull request.

- [Workspace packages](#workspace-packages)
- [API: NestJS modules](#api-nestjs-modules)
- [Worker: pipeline and stages](#worker-pipeline-and-stages)
- [Web: Next.js app structure](#web-nextjs-app-structure)
- [Dependency rules](#dependency-rules)

## Workspace packages

Edges are `workspace:*` entries in each `package.json`. Solid lines are runtime `dependencies`; `@codepilot/config` (shared `tsconfig` and Jest preset) is a dev dependency of every package and app and is drawn once, dashed.

```mermaid
flowchart LR
  subgraph apps
    web["@codepilot/web"]
    api["@codepilot/api"]
    worker["@codepilot/worker"]
  end
  subgraph packages
    contracts["@codepilot/contracts"]
    agentcore["@codepilot/agent-core"]
    github["@codepilot/github"]
    obs["@codepilot/observability"]
    config["@codepilot/config"]
  end
  subgraph services
    sandbox["@codepilot/sandbox-runner"]
  end

  web --> contracts
  api --> contracts
  api --> agentcore
  api --> github
  api --> obs
  worker --> contracts
  worker --> agentcore
  worker --> github
  worker --> obs
  worker --> sandbox
  agentcore --> contracts
  obs --> agentcore
  packages -. dev .-> config
```

| Package | Workspace dependencies | Used by |
| --- | --- | --- |
| `@codepilot/contracts` | none | web, api, worker, agent-core |
| `@codepilot/agent-core` | contracts | api, worker, observability |
| `@codepilot/github` | none | api (sign-in, installation sync, issue listing for the import), worker (git, pull requests, reconciliation) |
| `@codepilot/observability` | agent-core (secret masking) | api and worker (logging, tracing); worker (OpenTelemetry metrics, [ADR 0020](../decisions/0020-worker-metrics.md)) |
| `@codepilot/sandbox-runner` | none | worker only |
| `@codepilot/config` | none | every package (dev only) |

Notes:

- `services/sandbox-runner` is a library, not a service. The worker imports `DockerSandbox` and calls it in-process; it drives the host Docker daemon through the `docker` CLI. See [deployment-topology.md](./deployment-topology.md).
- The web app depends only on `contracts`, and client components import only its types ([ADR 0010](../decisions/0010-developer-dashboard.md) §5).
- No package depends on an app, and nothing depends on `sandbox-runner` except the worker.

## API: NestJS modules

`AppModule` (`apps/api/src/app.module.ts`) imports the feature modules and registers `HealthController` and `OpenApiController` directly. `CoreModule` is `@Global()`, so every module receives its exports without importing it.

```mermaid
flowchart TB
  app[AppModule] --> core
  app --> auth[AuthModule]
  app --> gh[GithubModule]
  app --> repos[RepositoriesModule]
  app --> tasks[TasksModule]
  app --> dash[DashboardModule]
  app --> inst[InstallationsModule]
  app --> audit[AuditLogsModule]
  app --> users[UsersModule]
  app -.-> health["HealthController (no module)"]
  app -.-> openapi["OpenApiController (no module)"]

  auth --> gh
  repos --> tasks
  repos --> gh
  dash --> tasks

  core["CoreModule (global): API_CONFIG, PrismaService, Redis, AuditService, SessionService, SessionGuard"]
  auth -. global .-> core
  gh -. global .-> core
  repos -. global .-> core
  tasks -. global .-> core
  dash -. global .-> core
  inst -. global .-> core
  audit -. global .-> core
  users -. global .-> core
```

| Module | Controllers | Providers | Exports | Imports |
| --- | --- | --- | --- | --- |
| `CoreModule` (global) | none | `API_CONFIG`, `PrismaService`, Redis client, `RedisShutdown`, `AuditService`, `SessionService`, `SessionGuard` | all but `RedisShutdown` | none |
| `AuthModule` | `AuthController` (`/auth`) | none | none | `GithubModule` |
| `GithubModule` | `GithubController` (`/github`), `WebhooksController` (`/github/webhooks`) | `GITHUB_API` (real client, or `UnconfiguredGitHubApi` when the App is not configured), `InstallationSyncService`, `IssueSyncService`, `WebhookService` | `GITHUB_API`, `InstallationSyncService`, `IssueSyncService` | none |
| `RepositoriesModule` | `RepositoriesController` (`/repositories`) | `RepositoriesService` | none | `TasksModule`, `GithubModule` |
| `TasksModule` | `TasksController` (`/tasks`) | `TasksService`, `TaskQueue`, `TaskLister` | `TaskLister` | none |
| `DashboardModule` | `DashboardController` (`/dashboard`, `/usage`) | `DashboardService` | none | `TasksModule` |
| `InstallationsModule` | `InstallationsController` (`/installations`) | `InstallationsService` | none | none |
| `AuditLogsModule` | `AuditLogsController` (`/audit-logs`) | `AuditLogsService` (reading; writing stays with `AuditService` in `CoreModule`) | none | none |
| `UsersModule` | `UserSettingsController` (`/me/settings`) | `UserSettingsService` | none | none |
| `AppModule` | `HealthController` (`/health`, `/health/live`), `OpenApiController` (`/openapi.json`) | none | none | all of the above |

Why the edges point this way:

- `AuthModule → GithubModule`: sign-in exchanges the OAuth code and syncs repository access through `GITHUB_API` and `InstallationSyncService`.
- `RepositoriesModule → GithubModule`: enabling a repository, and `POST /repositories/:id/issues/sync`, hand the repository to the exported `IssueSyncService`, which imports its open issues in the background through `GITHUB_API.listOpenIssues` (backed by `GitHubAppClient.listOpenIssues` in `@codepilot/github`). The import and the `issues` webhook write through one upsert (`github/issue-upsert.ts`) ([ADR 0021](../decisions/0021-issue-import-and-user-settings-scope.md)).
- `RepositoriesModule → TasksModule` and `DashboardModule → TasksModule`: both list tasks through the exported `TaskLister`, so every list applies the same visibility rule ([ADR 0010](../decisions/0010-developer-dashboard.md) §3).
- `InstallationsModule`, `AuditLogsModule`, and `UsersModule` import nothing: each reads through `PrismaService` from the global `CoreModule` and applies its own visibility rule (installations through `repository_access`, audit entries by actor or ADMIN permission, settings by the session's user).
- `OpenApiController` builds the document from the `@codepilot/contracts` schemas and the route table in `apps/api/src/openapi/`; it has no providers, so it needs no module.
- `TasksModule` exports only `TaskLister`. `TaskQueue` (BullMQ producer) and `TasksService` stay private: only task routes enqueue work.
- Cross-cutting request handling lives outside the module graph, in `apps/api/src/common` and `main.ts`: request context and logging, the JSON-only body guard, the Zod body pipe, cookies, and constant-time comparison.

## Worker: pipeline and stages

The worker has no DI container. `apps/worker/src/main.ts` builds every dependency once and passes it to stage factories; each stage is a `StageHandler` keyed by the task status it handles. Arrows are imports or constructor arguments.

```mermaid
flowchart TB
  main[main.ts] --> jp[job-processor.ts]
  main --> factory["model/factory.ts: Anthropic, Gemini, Ollama"]
  main --> instr[instrumentation.ts]
  main --> metrics[metrics.ts]
  instr --> metrics
  main --> health[health.ts]
  main --> shutdown[shutdown.ts]
  main --> reconcile[pull-requests/reconcile.ts]
  jp --> pipeline[pipeline.ts]
  jp --> taskstate["task-state.ts (compare-and-set + task_events)"]
  jp --> cancel[cancellation.ts]

  main --> analyze["ANALYZING: analysis/analyze-stage.ts"]
  main --> plan["PLANNING: planning/plan-stage.ts"]
  main --> patch["GENERATING_PATCH: patching/patch-stage.ts"]
  main --> checks["RUNNING_CHECKS: checks/checks-stage.ts"]
  main --> repair["REPAIRING: patching/repair-stage.ts"]
  main --> openpr["OPENING_PR: pull-requests/open-pr-stage.ts"]

  analyze --> scan[analysis/scan.ts]
  analyze --> snap[analysis/snapshot-store.ts]
  analyze --> retr[analysis/retriever.ts]
  analyze --> ws[analysis/workspace.ts]
  analyze --> git[git/git.ts]

  plan --> sm[model/structured-model.ts]
  plan --> runs[runs.ts]

  patch --> round[patching/patch-round.ts]
  repair --> round
  round --> sm
  round --> runs
  round --> wf[patching/workspace-files.ts]
  round --> pops[git/patch-ops.ts]
  patch --> source[git/source.ts]
  repair --> source
  checks --> source
  openpr --> source
  openpr --> pops
  source --> git
  source --> pops

  checks -. "SandboxRunner interface" .-> sandbox["@codepilot/sandbox-runner: DockerSandbox"]
  main --> sandbox
```

| Status handled | Stage | Talks to | Packages used |
| --- | --- | --- | --- |
| `QUEUED` | inline in `main.ts` | nothing | contracts |
| `ANALYZING` | `createAnalyzeStage` | GitHub (git fetch, REST), PostgreSQL | agent-core (analysis), github |
| `PLANNING` | `createPlanStage` | model provider, PostgreSQL | agent-core (planning) |
| `GENERATING_PATCH` | `createPatchStage` | GitHub (git fetch), model provider, PostgreSQL | agent-core (patching, branch policy) |
| `RUNNING_CHECKS` | `createChecksStage` | GitHub (git fetch), Docker daemon, PostgreSQL | agent-core (command and repair policy, output), sandbox-runner |
| `REPAIRING` | `createRepairStage` | GitHub (git fetch), model provider, PostgreSQL | agent-core (`planForRepair`, patching) |
| `OPENING_PR` | `createOpenPullRequestStage` | GitHub (git push, REST), PostgreSQL | agent-core (PR body, branch policy), github |
| (maintenance queue) | `reconcilePullRequests` | GitHub (REST), PostgreSQL | agent-core (`nextPullRequestState`), github |

- `instrumentStages`, `traceModel`, and `traceSandbox` wrap the stages, the models, and the sandbox with log context and spans; they do not change behaviour ([ADR 0011](../decisions/0011-structured-logging-and-tracing.md)). They also record stage durations, model tokens, and sandbox run durations through `WorkerMetrics` (`metrics.ts`); `main.ts` records task outcomes from the BullMQ `completed` and `failed` events and, when metrics export is on, samples the task queue's depth. Metric attributes are bounded names only, never ids or content; the meter and exporter come from `@codepilot/observability` ([ADR 0020](../decisions/0020-worker-metrics.md)).
- Stages never import each other. They share state only through the database (`agent_tasks`, `implementation_plans`, `patches`, `test_runs`), which is what lets a redelivered job resume ([state-machine.md](./state-machine.md)).
- Two BullMQ queues: `QUEUES.AGENT_TASKS` (the pipeline, concurrency `WORKER_CONCURRENCY`) and `QUEUES.MAINTENANCE` (PR reconciliation, concurrency 1, one repeating scheduler entry).

## Web: Next.js app structure

App Router under `apps/web/src/app`. Pages are server components that call the API with `apiGet` (`src/lib/api.ts`, `server-only`, forwards the session cookie) and pass plain props down. Client components (`"use client"`) handle interaction and call the same-origin `/api` proxy with `fetch`.

| Route | Server page | Interactive client components (mutations, polling, filters) |
| --- | --- | --- |
| `/` | `app/page.tsx`: dashboard (review queue, activity, PRs, spend) | none |
| `/tasks` | `app/tasks/page.tsx`: filtered, paged list | `repository-filter.tsx` |
| `/tasks/new` | `app/tasks/new/page.tsx`: repository and open-issue selection | `new-task-form.tsx` |
| `/tasks/[id]` | `app/tasks/[id]/page.tsx`: stepper, plan, patches and diff, checks, PR, log, runs | `plan-review.tsx`, `cancel-button.tsx`, `open-pr-button.tsx`, `auto-refresh.tsx` (polls every 3 s while active) |
| `/repositories` | `app/repositories/page.tsx` | `repository-toggle.tsx` |
| `/repositories/[id]` | `app/repositories/[id]/page.tsx`: index state, open-issue count, checks status, tasks | `repository-toggle.tsx` |
| `/repositories/[id]/checks` | `app/repositories/[id]/checks/page.tsx` | `checks-form.tsx` |
| `/usage` | `app/usage/page.tsx` | none |

Shared files:

- `app/layout.tsx` (header, `NavMenu`, `SignOutButton`, `Providers`), `app/providers.tsx` (Ant Design registry and theme, follows `prefers-color-scheme`), `app/error.tsx`, `app/not-found.tsx`, `app/globals.css` (Tailwind 4) and `app/antd-dark.css` (generated dark variables).
- `src/components/`: `page-header`, `section`, `stat-card`, `data-table`, `empty-state`, `route-tabs`, `button-link`.
- `src/lib/`: `api.ts` (server-only fetch), `diff.ts` (unified diff parser), `progress.ts` (stepper from task events), `format.ts`, `theme.ts` and `theme-css.ts` (design tokens; see [ADR 0014](../decisions/0014-ui-ant-design-and-tailwind.md)).
- `e2e/`: Playwright tests and the dependency-free fixture API they run against.

`next.config.ts` rewrites `/api/*` to `API_ORIGIN` at build time, so browsers only ever talk to the web origin.

## Dependency rules

These hold today and are the review checklist for changes:

1. `contracts` depends on nothing in the workspace. It holds types, Zod schemas, the task state machine, and queue payloads.
2. `agent-core` is pure policy and prompt logic over `contracts`: no database, network, or process spawning. Its only file-system access is the `realpath` check in the path policy.
3. Only the worker imports `sandbox-runner`, and only through the `SandboxRunner` interface in `checks-stage.ts` (tests substitute a fake).
4. The API never calls a model provider or the Docker daemon. The web app never calls GitHub or a model.
5. API feature modules share code by exporting a provider (as `TasksModule` exports `TaskLister`), never by reaching into another module's files.
6. Client components import types only from `contracts` ([ADR 0010](../decisions/0010-developer-dashboard.md) §5, revisited in [ADR 0016](../decisions/0016-frontend-data-fetching.md)).
