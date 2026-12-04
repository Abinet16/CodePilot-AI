# Development roadmap

- Owner: System Architect (backlog), Orchestrator (scheduling)
- Last updated: 2026-12-04
- Base branch for the hardening plan: `release/v1-hardening`

What is built, what is planned before `v1.0.0`, who owns each item, what it depends on, and how it is accepted. Requirements are in [PRD.md](PRD.md); architecture in [ARCHITECTURE.md](ARCHITECTURE.md).

- [Completed](#completed)
- [Planned: 6-day hardening plan](#planned-6-day-hardening-plan)
- [Follow-ups from Day 1 and Day 2](#follow-ups-from-day-1-and-day-2)
- [Dependency graph](#dependency-graph)
- [Known accepted risks](#known-accepted-risks)

## Completed

Summarised from the git history, [CHANGELOG.md](../CHANGELOG.md), and the ADRs. Each item shipped with unit and, where it touches PostgreSQL, Redis, git, or Docker, integration tests that run in CI.

| Milestone | Delivered | Decisions |
| --- | --- | --- |
| Week 1: foundation | pnpm monorepo (web, API, worker, shared packages), PostgreSQL schema and migrations, the explicit task state machine with compare-and-set transitions, CI | [0001](decisions/0001-modular-monolith-and-explicit-state-machine.md), [0002](decisions/0002-toolchain-versions.md) |
| Week 2: GitHub App and access | Sign in with GitHub, hashed opaque sessions, access derived from GitHub permissions, installation and repository webhooks with signature checks and delivery dedupe | [0003](decisions/0003-github-derived-access-and-opaque-sessions.md) |
| Week 3: tasks and analysis | Task creation from issues or descriptions; pinned SHA; hardened shallow fetch; file filtering, project detection, symbols, chunks, full-text search; bounded context package | [0004](decisions/0004-repository-analysis-and-retrieval.md) |
| Week 4: planning and orchestration | Structured, validated plans; plan approval and revision (up to 3); agent runs, usage, cost, task token budget; stage timeouts, transient retries, cancellation | [0005](decisions/0005-structured-planning-and-orchestration.md) |
| Week 5: patch generation | Find/replace edits confined to the plan, size limits, commits on `codepilot/…` branches, versioned patches | [0006](decisions/0006-patch-generation-and-git-workflow.md) |
| Week 6: checks and repair | Maintainer-configured checks, one sandbox container per command, bounded and masked output, bounded repair within the plan | [0007](decisions/0007-sandboxed-checks-and-bounded-repair.md) |
| Week 7: pull requests | Reviewer-requested draft PRs, idempotent push and creation, neutralized body, PR state from webhooks and reconciliation | [0008](decisions/0008-pull-request-integration.md) |
| Week 8: dashboard | Review queue, task lists with cursor pagination, task page (stepper, versions, diff viewer, checks, log, model calls), repository and usage pages, Playwright tests against a fixture API | [0010](decisions/0010-developer-dashboard.md) |
| Task 0: providers and dependencies | Gemini and Ollama adapters behind `StructuredModel`; zod 4; dependency overrides for advisories; `pnpm audit` in CI | [0009](decisions/0009-pluggable-model-providers.md), [0002](decisions/0002-toolchain-versions.md) |
| Task 1: observability | Structured JSON logs with request and task context, secret masking, OpenTelemetry traces over OTLP/HTTP | [0011](decisions/0011-structured-logging-and-tracing.md) |
| Task 2: security and failure testing | Threat-model coverage matrix, authorization matrix over every route, attack and recovery suites (crashes, stalls, Redis restart, database outage) | [0012](decisions/0012-security-and-failure-testing.md) |
| Task 3: agent evaluation | Ten-case benchmark through the real stages; first committed results (Ollama, qwen2.5-coder 1.5B: 4/10, 0 unsafe) | [0013](decisions/0013-agent-evaluation.md) |
| Task 4: deployment | Production images, single-host Compose stack, migrate service, health endpoints, graceful shutdown, release workflow | [0015](decisions/0015-deployment.md) |
| Task 5: UI migration | Ant Design 6 and Tailwind 4, shared design tokens, light and dark themes following the system preference | [0014](decisions/0014-ui-ant-design-and-tailwind.md) |
| v1 hardening (before Day 1) | `effect` override for GHSA-7589-6fvf-x4pw; JSON-only webhook note; deployment threats in the threat model; liveness route in the authorization matrix | [threat model](security/threat-model.md) |
| Hardening Day 1 | Architecture documentation (PRD, this roadmap, module and deployment diagrams, index pages); the `ApiError` envelope on every error; Redis-backed rate limiting with `TRUST_PROXY` | [0016](decisions/0016-frontend-data-fetching.md), [0017](decisions/0017-bounded-read-only-tool-calling.md), [0018](decisions/0018-credentials-at-rest.md), [0019](decisions/0019-api-error-format-and-rate-limiting.md) |
| Hardening Day 2 | Response contracts as Zod schemas and an OpenAPI 3.1 document; sorting and cursor pagination; issue import on enable; installations, audit-log, task-runs, and settings endpoints; dashboard PRs and activity; Trivy image scanning, deployment smoke test, sandbox image publishing, worker metrics and a monitoring overlay | [0020](decisions/0020-worker-metrics.md), [0021](decisions/0021-issue-import-and-user-settings-scope.md) |

## Planned: 6-day hardening plan

Each item: objective, owner agent, dependencies, acceptance criteria, tests required. Items marked with a contract change (shared types, API responses, schema) need Architect review before merge, per the shared development rules. All work branches from `release/v1-hardening`.

### Day 1

#### D1-A. Architecture documentation (System Architect)

- **Status:** Done (Day 1). PRD, this roadmap, module and deployment-topology diagrams, index pages, and ADRs 0016–0019 merged.
- **Objective:** Documentation foundation for the hardening plan: PRD, this roadmap, module and deployment diagrams, index pages, ADRs 0016–0019.
- **Dependencies:** none.
- **Acceptance criteria:** every diagram edge and statement matches the code; every relative link resolves; ADRs follow the existing format.
- **Tests required:** link check over the new and changed documents.

#### D1-B. Global exception filter and shared `ApiError` (Backend) · contract change

- **Status:** Done (Day 1). A global filter returns the `ApiError` envelope with the request id for every non-2xx response; unexpected errors are a generic `500`.
- **Objective:** One error envelope `{ statusCode, error, message, issues?, requestId }` for every non-2xx response ([ADR 0019](decisions/0019-api-error-format-and-rate-limiting.md)).
- **Dependencies:** ADR 0019.
- **Acceptance criteria:**
  - `ApiError` type and Zod schema exported from `@codepilot/contracts`.
  - Validation failures (Zod pipe, query parsing) return `400` with `issues`.
  - Unexpected errors return `500` with `"Internal server error"`; the original error is logged with the request id and never appears in the body.
  - Documented status codes are unchanged; the authorization matrix still passes.
  - The JSON-only `415` and body-parser errors use the envelope.
  - `docs/api/endpoints.md` documents the envelope.
- **Tests required:** unit tests for the filter (HttpException, Zod issues, unknown error, Prisma error); integration test asserting the envelope and `x-request-id` on `400`, `401`, `404`, `409`, `415`, `500`; a test that a thrown error's message is absent from the `500` body.

#### D1-C. Redis-backed rate limiting (Backend)

- **Status:** Done (Day 1). Redis-backed per-user and per-IP limits with stricter policies, `429` with `Retry-After`, fail-open, and `TRUST_PROXY` for `X-Forwarded-For`.
- **Objective:** Limit request rates per user (signed in) or per IP, stricter on sign-in, task creation, plan review, and PR requests; generous on webhooks ([ADR 0019](decisions/0019-api-error-format-and-rate-limiting.md)).
- **Dependencies:** D1-B (the `429` body uses the envelope).
- **Acceptance criteria:**
  - Counters in the existing Redis, atomic, with expiry; limits configurable through the environment with defaults.
  - `429` with `Retry-After` and the envelope; health routes exempt.
  - Client IP from `X-Forwarded-For` only with a configured trusted-proxy count.
  - Fails open (with a warning log) when Redis is unavailable.
- **Tests required:** unit tests for key selection and window arithmetic; integration tests against Redis for per-user and per-IP limits, the stricter routes, webhook limit, `Retry-After`, exempt health routes, and fail-open behaviour.

### Day 2

#### D2-A. OpenAPI from the Zod contracts (Backend) · contract change

- **Status:** Done (Day 2), with a deviation: the document is served at `/api/openapi.json`, not `/api/docs`, and committed as `docs/api/openapi.json`; it is generated with `z.toJSONSchema` and drift-tested ([ADR 0021](decisions/0021-issue-import-and-user-settings-scope.md)).
- **Objective:** A generated OpenAPI 3.1 document served at `/api/docs` (JSON) from the same Zod schemas the API validates with.
- **Dependencies:** D1-B (error responses documented as `ApiError`).
- **Acceptance criteria:** every route in the authorization matrix appears with its request and response schemas, auth requirement, and error responses; generation is deterministic and checked in CI (fails on drift).
- **Tests required:** a test that enumerates controller routes and asserts each has an OpenAPI operation; a snapshot or drift check of the generated document.

#### D2-B. Sorting and pagination on lists (Backend) · contract change

- **Status:** Done (Day 2). Allowlisted `sort`/`order` and opaque cursors bound to the sort on `/tasks`, `/repositories`, `/repositories/:id/issues`, and `/audit-logs`; visibility applied before paging.
- **Objective:** Consistent cursor pagination and an allowlisted `sort` parameter on `/tasks`, `/repositories`, and `/repositories/:id/issues`.
- **Dependencies:** D2-A (documented in the OpenAPI output).
- **Acceptance criteria:** stable ordering with a unique tie-breaker; opaque cursors bound to the sort; unknown sort fields and malformed cursors are `400`; existing default orders unchanged; visibility rules (`TaskLister`, `repository_access`) unchanged.
- **Tests required:** integration tests for each list: page boundaries, each sort field and direction, invalid cursor and sort, and no cross-user leakage.

#### D2-C. Issue backfill on repository enable (Backend)

- **Status:** Done (Day 2), with a deviation: the import runs inside the API with the repository row as a durable job (compare-and-set claim, bounded retries, periodic sweep), not as a queued job ([ADR 0021](decisions/0021-issue-import-and-user-settings-scope.md)). Known gaps are listed under [follow-ups](#follow-ups-from-day-1-and-day-2).
- **Objective:** When a repository is enabled, import its open issues from GitHub so tasks can start without waiting for webhooks.
- **Dependencies:** none (uses existing installation-scoped REST and the `issues` upsert).
- **Acceptance criteria:** backfill runs outside the request path (a queued job), is idempotent (upsert on `(repository_id, github_issue_number)`), skips pull requests, is bounded (page and count limits), and never grants access.
- **Tests required:** integration tests with the fake GitHub: first enable imports, re-enable does not duplicate, webhook updates after backfill win by timestamp, GitHub failure leaves the repository enabled and is retried.

#### D2-D. Read endpoints for installations, audit logs, and user settings (Backend) · contract change

- **Status:** Done (Day 2). `GET /installations`, `GET /audit-logs` (own entries plus repositories the user administers), `GET`/`PATCH /me/settings` (theme only), plus `GET /tasks/:id/runs` and `POST /repositories/:id/issues/sync`; the authorization matrix covers 7 more routes.
- **Objective:** `GET` endpoints for the user's installations, audit entries for repositories they can access, and their settings.
- **Dependencies:** D2-B (pagination for audit logs). User settings need an Architect decision first: there is no settings table today ([PRD open question 3](PRD.md#10-open-questions)).
- **Acceptance criteria:** every route added to the authorization matrix; audit metadata stays redacted; unknown and forbidden are `404`.
- **Tests required:** authorization matrix entries; integration tests for visibility and redaction.

#### D2-E. Dashboard recent PRs and activity feed (Backend) · contract change

- **Status:** Done (Day 2). `DashboardResponse` gained `recentPullRequests` (5) and `recentActivity` (15) under the `/tasks` visibility rule; the e2e fixture API serves both.
- **Objective:** Add recent pull requests and a recent-activity feed (task events) to `DashboardResponse`.
- **Dependencies:** none.
- **Acceptance criteria:** built from the same visibility rule as `/tasks`; bounded sizes; no extra query per item.
- **Tests required:** integration tests for content, bounds, and visibility; fixture API updated for the web e2e suite.

#### D2-F. Container image scanning (Sandbox & DevOps)

- **Status:** Done (Day 2). The CI `images` job and the release workflow scan all four images with a pinned, checksum-verified Trivy; exceptions with expiry dates in `.trivyignore.yaml`. Passing on GitHub still to be confirmed after push.
- **Objective:** Trivy scans of the api, worker, web, and sandbox images in CI.
- **Dependencies:** none.
- **Acceptance criteria:** CI fails on fixable HIGH or CRITICAL findings; accepted exceptions listed in a checked-in ignore file with reasons and expiry dates; action pinned by commit SHA.
- **Tests required:** the CI job itself, shown passing on the branch.

#### D2-G. CI deploy smoke test (Sandbox & DevOps)

- **Status:** Done (Day 2). The CI `smoke` job runs `infra/ci/smoke.sh` against the Compose stack, including the `TRUST_PROXY` checks. Passing on GitHub still to be confirmed after push.
- **Objective:** A CI job that runs `docker compose -f deploy/compose.yml config`, brings the stack up with generated secrets, and probes `GET /api/health` and the worker's `/health`.
- **Dependencies:** none.
- **Acceptance criteria:** job fails if any service is unhealthy or `migrate` exits non-zero; logs collected on failure; stack torn down.
- **Tests required:** the CI job itself, shown passing.

#### D2-H. Publish the sandbox image (Sandbox & DevOps)

- **Status:** Done (Day 2). `release-images.yml` scans, then publishes `sandbox-node` with the app images, with provenance and SBOM.
- **Objective:** Build and publish `codepilot/sandbox-node` alongside the app images on `v*` tags, with provenance and SBOM.
- **Dependencies:** D2-F (scanned before publish).
- **Acceptance criteria:** the release workflow publishes four images; `docs/deployment.md` documents pulling it instead of building.
- **Tests required:** release workflow dry run on a branch (build without push).

#### D2-I. OpenTelemetry collector example and queue and stage metrics (Sandbox & DevOps)

- **Status:** Done (Day 2). Worker OpenTelemetry metrics ([ADR 0020](decisions/0020-worker-metrics.md)), an optional collector and Prometheus overlay (`deploy/compose.monitoring.yml`, `infra/monitoring/`) with tested alert rules, and a `monitoring-config` CI job.
- **Objective:** A documented collector configuration for the Compose stack, plus metrics for queue depth, job outcomes, and stage durations.
- **Dependencies:** none.
- **Acceptance criteria:** metrics exported over OTLP with no task content in labels; collector example optional (stack still runs without it); documented in `docs/deployment.md`.
- **Tests required:** unit tests that metrics are recorded with the in-memory exporter; a test that labels contain only ids and status names.

### Day 3

#### D3-A. Frontend foundations (Frontend)

- **Objective:** Theme toggle with stored preference, toasts, skeleton loading, `global-error.tsx`, client form validation, mobile navigation drawer, a typed client for mutations, and TanStack Query for interactive parts ([ADR 0016](decisions/0016-frontend-data-fetching.md)).
- **Dependencies:** D1-B (`ApiError` for error display); ADR 0016.
- **Acceptance criteria:**
  - Reads stay in server components; client components import only types from `@codepilot/contracts`.
  - Theme preference in a cookie read on the server, so the first paint is correct.
  - Every mutation goes through the typed client and shows pending, success, and error states consistently.
  - Live task status replaces the blind 3-second page refresh.
  - First-load JavaScript per route recorded before and after; pages without interactive parts do not grow.
  - Skeletons do not break real `404` status codes (ADR 0010 §6).
- **Tests required:** Jest tests for the typed client and the client/server validation parity test; Playwright tests for theme persistence, toasts on success and error, form validation, mobile navigation, and live status changes.

#### D3-B. Per-stage token budgets (AI Engineering)

- **Objective:** Split `TASK_TOKEN_BUDGET` into per-stage limits (planning, patch, repair) in addition to the task total.
- **Dependencies:** none.
- **Acceptance criteria:** a stage stops before a call that would exceed its budget and fails the task with a clear reason; defaults keep current behaviour reachable; budgets recorded with runs.
- **Tests required:** unit tests for the budget check; integration test that a stage budget stops spending while the task budget remains.

#### D3-C. Baseline check run on the unpatched commit (AI Engineering)

- **Objective:** Run the configured checks once on `base_sha` so pre-existing failures are visible and not blamed on the patch; report a regression metric.
- **Dependencies:** none (sandbox and checks stage exist).
- **Acceptance criteria:** baseline stored as a `test_runs` row distinguishable from patch verifications (schema change reviewed by the Architect); decision logic treats a check that also fails on the base as pre-existing and reports it; shown on the task page and in the PR evidence.
- **Tests required:** integration tests with a fixture whose base already fails one check: the patch is judged on the other checks; regression counted only for checks that passed on the base.

#### D3-D. Retrieval-quality and human-acceptance metrics (AI Engineering)

- **Objective:** Add to the evaluation harness the share of expected files present in the context package, and, from production data, first-version plan approval and PR merge rates.
- **Dependencies:** none.
- **Acceptance criteria:** metrics defined in `docs/evaluation/README.md`; computed from stored data only.
- **Tests required:** unit tests for the metric computations on fixed inputs.

### Day 4

#### D4-A. Remaining pages and dashboard additions (Frontend)

- **Objective:** Integrations (installations), settings, issues, landing, sign-in and error pages; a file tree for the diff viewer; recent PRs and activity on the dashboard.
- **Dependencies:** D2-D (installations, settings, audit endpoints), D2-E (dashboard data), D3-A (foundations).
- **Acceptance criteria:** every page server-rendered with real `404`s; all model, issue, and diff text rendered as text; signed-out users see the landing and sign-in pages, not errors.
- **Tests required:** Playwright tests per page against the fixture API, including the HTML-injection test for any new text surface.

#### D4-B. Install-step egress restriction (Sandbox & DevOps)

- **Objective:** The install step reaches only package registries (allowlist or a caching registry proxy) instead of the open internet.
- **Dependencies:** PRD open question 2 resolved.
- **Acceptance criteria:** install succeeds for npm, pnpm, and yarn projects; any other destination is refused; checks remain `--network none`; documented in the threat model.
- **Tests required:** container tests: install from the allowed registry succeeds, a request to another host fails.

#### D4-C. Disk quotas for `/workspace` and `/cache` (Sandbox & DevOps)

- **Objective:** Bound disk use by sandbox containers, which today write to host bind mounts without a size limit.
- **Dependencies:** none.
- **Acceptance criteria:** a configurable quota per verification; exceeding it fails the check run as a resource-limit violation without affecting the host or other tasks.
- **Tests required:** a disk-exhaustion container test that writes past the quota and asserts the failure classification and host free space unchanged.

#### D4-D. Optional gVisor runtime (Sandbox & DevOps)

- **Objective:** A `SANDBOX_RUNTIME` setting that passes `--runtime` (for example `runsc`) to sandbox containers.
- **Dependencies:** none.
- **Acceptance criteria:** default unchanged; when set, the runtime is verified at startup like the image; documented with host setup steps.
- **Tests required:** unit test of the `docker run` arguments; container tests run under gVisor in CI if the runner supports it, otherwise documented as a manual check.

### Day 5

#### D5-A. Import-graph retrieval (AI Engineering)

- **Objective:** Add files imported by, and importing, the directly relevant files to the context package.
- **Dependencies:** D3-D (retrieval quality measured before and after).
- **Acceptance criteria:** imports resolved statically from indexed TypeScript/JavaScript only; budget unchanged; retrieval-quality metric does not regress.
- **Tests required:** unit tests on fixture import graphs (relative, index files, path aliases if supported, cycles); evaluation comparison recorded.

#### D5-B. Repair re-retrieval (AI Engineering)

- **Objective:** Before a repair, retrieve context for symbols and files named in the failing output.
- **Dependencies:** D5-A.
- **Acceptance criteria:** failing output stays fenced as untrusted; repair edits still limited to `planForRepair(plan)`.
- **Tests required:** integration test where the fix needs a file only named in the failure output; the hostile-check-output test still passes.

#### D5-C. Bounded read-only tool calling (AI Engineering)

- **Objective:** `read_file`, `search_symbols`, `list_directory` over the indexed commit, per [ADR 0017](decisions/0017-bounded-read-only-tool-calling.md).
- **Dependencies:** D3-B (per-stage budgets cover tool turns).
- **Acceptance criteria:** per-stage call limits; path policy on every call; results fenced; fallback when the provider or model lacks tool support; threat model and coverage matrix updated.
- **Tests required:** unit tests per adapter against recorded tool-use shapes; integration tests for limit enforcement, a traversal attempt, a secret path, an injected instruction in a tool result, and fallback.

#### D5-D. Contract tests (QA & Security)

- **Objective:** Validate API responses against the Zod response schemas, and the e2e fixture API against the same schemas.
- **Dependencies:** D1-B, D2-A.
- **Acceptance criteria:** every documented route has a response schema check; the fixture API fails CI when it drifts.
- **Tests required:** the contract suites themselves.

#### D5-E. Accessibility scan (QA & Security)

- **Objective:** axe scan of every page in the Playwright suite, light and dark.
- **Dependencies:** D3-A, D4-A.
- **Acceptance criteria:** no serious or critical violations; exceptions documented.
- **Tests required:** the axe suite in CI.

#### D5-F. Full-stack end-to-end and API service unit tests (QA & Security)

- **Objective:** One end-to-end run through the real API, worker, PostgreSQL, Redis, and sandbox with a fake GitHub and scripted model; unit tests for API services not yet covered at unit level.
- **Dependencies:** D2-G (stack runs in CI).
- **Acceptance criteria:** the run goes issue → plan approval → checks → PR request → `PR_OPENED` with assertions on stored state.
- **Tests required:** the suites themselves.

### Day 6

#### D6-A. Release gate (QA & Security)

- **Objective:** Decide whether `v1.0.0` can be tagged.
- **Dependencies:** all items above.
- **Acceptance criteria:**
  - Full run of lint, typecheck, unit, integration, e2e, contract, accessibility, and image-scan suites with recorded results (commands, counts, durations).
  - A defect report with severity and status for every open issue.
  - A dated security test report updating `docs/security/test-coverage.md`.
  - An evaluation run on a stronger model (hosted, or a larger local model) with `--repeat 3`, committed under `docs/evaluation/results/`.
  - A release-readiness assessment with a go or no-go recommendation and the remaining accepted risks.
- **Tests required:** everything above, executed, with results recorded rather than claimed.

## Follow-ups from Day 1 and Day 2

Found while integrating Day 1 and Day 2. Each is small; owners and days are proposals for the Orchestrator.

| Follow-up | Why | Owner | When |
| --- | --- | --- | --- |
| Reconcile issues closed or deleted on GitHub while no webhook arrived | The import lists open issues only and never removes rows, so missed `closed`/`deleted` webhooks leave stale open issues ([ADR 0021](decisions/0021-issue-import-and-user-settings-scope.md)) | Backend | Before D6-A |
| Close the delete-versus-import race | An `issues.deleted` webhook during an import can let the import re-create the deleted issue, because no row (tombstone) is left to compare against | Backend | Before D6-A |
| Order `recentPullRequests` by last update, or say it is by open time | The dashboard lists the 5 newest PRs by `pull_requests.created_at` (open time) while showing GitHub's last update | Backend, Frontend | Day 3 or 4 |
| Add the new routes to the e2e fixture API | `apps/web/e2e/fixture-api.mjs` has no `/installations`, `/audit-logs`, `/me/settings`, `/tasks/:id/runs`, or `/repositories/:id/issues/sync`; D4-A pages need them | Frontend | Day 3 (with D3-A) |
| Make the web `/api` proxy set `X-Forwarded-For` to its own peer | Today the proxy forwards the header unchanged, so `TRUST_PROXY=1` is only safe behind a TLS proxy that is the only path to the web port ([deployment.md](deployment.md#client-ips-behind-proxies)); setting it from the socket peer would make `1` safe without a front proxy | Frontend | Day 3 |
| Show a friendly message for `429` in the web app | Rate-limited actions should say when to retry (`Retry-After`) instead of a generic error | Frontend | Day 3 (with D3-A) |
| Confirm the new CI jobs pass on GitHub | `images`, `smoke`, and `monitoring-config` were verified locally only; confirm them on the first push of `release/v1-hardening` | Sandbox & DevOps | After push |
| Bump `NPM_VERSION` in the sandbox image and drop the tar entries from `.trivyignore.yaml` | npm 11.21.3 bundles a vulnerable tar; once an npm release bundling tar >= 8.0.2 is two weeks old, bump `services/sandbox-runner/Dockerfile` and remove the exceptions (they expire 2027-01-15 and the scan fails after that) | Sandbox & DevOps | By 2027-01-15 |

## Dependency graph

```mermaid
flowchart LR
  D1A[D1-A docs] --> D1B[D1-B error envelope]
  D1B --> D1C[D1-C rate limiting]
  D1B --> D2A[D2-A OpenAPI]
  D2A --> D2B[D2-B sort and pagination]
  D2B --> D2D[D2-D installations, audit, settings]
  D2F[D2-F image scanning] --> D2H[D2-H publish sandbox image]
  D1B --> D3A[D3-A frontend foundations]
  D3A --> D4A[D4-A remaining pages]
  D2D --> D4A
  D2E[D2-E dashboard PRs and activity] --> D4A
  D3D[D3-D retrieval metrics] --> D5A[D5-A import-graph retrieval]
  D5A --> D5B[D5-B repair re-retrieval]
  D3B[D3-B per-stage budgets] --> D5C[D5-C tool calling]
  D1B --> D5D[D5-D contract tests]
  D2A --> D5D
  D3A --> D5E[D5-E axe scan]
  D4A --> D5E
  D2G[D2-G deploy smoke] --> D5F[D5-F full-stack e2e]
  D1C & D2B & D2C[D2-C issue backfill] & D2I[D2-I metrics] & D3C[D3-C baseline checks] & D4B[D4-B egress] & D4C[D4-C disk quota] & D4D[D4-D gVisor] & D5B & D5C & D5D & D5E & D5F & D2H --> D6A[D6-A release gate]
```

## Known accepted risks

Taken from the [threat model](security/threat-model.md) and [deployment guide](deployment.md#the-docker-socket). They are accepted for a single-team deployment on a dedicated host and must be revisited before any wider audience.

| Risk | Why accepted today | Mitigation available | Roadmap item that reduces it |
| --- | --- | --- | --- |
| Hostile code escapes a sandbox container through a kernel or runtime flaw | Standard container runtime only; the worker host keeps nothing else of value | Dedicated host or VM; hardened runtime (gVisor, Kata, Firecracker) | D4-D (optional gVisor) |
| The worker's Docker socket is root-equivalent on the host | The worker must start sandbox containers; the alternatives do not work on every host out of the box | Dedicated host; socket proxy (not a boundary on its own); rootless Docker; a separate sandbox daemon over mutual TLS | D4-D; a separate sandbox daemon is not yet scheduled |
| Database and Redis passwords visible on the host (Redis command line, shared env file) | Host-local exposure only; `deploy/.env` is mode 600 | Dedicated host | none scheduled |
| Every secret in `deploy/.env` is in the environment of `migrate`, `api`, and `worker` | One shared env file keeps configuration in one place ([deployment topology](architecture/deployment-topology.md#who-holds-which-secret)) | Per-service env files or Docker secrets | none scheduled |
| One Compose network with no segmentation between services | PostgreSQL and Redis are unpublished and password-protected | Separate internal networks per tier | none scheduled |
| The install step has unrestricted outbound network | Install scripts are disabled by policy and no credentials are in the container | Registry allowlist or caching proxy | D4-B |
| Sandbox disk use is unbounded on the host bind mounts | Time, memory, CPU, and pids limits bound most abuse | Disk quota | D4-C |
| A repair weakens tests inside planned files | Left to the human diff review, which is mandatory before a PR | Reviewer attention; baseline runs make changed outcomes visible | D3-C |
