# CodePilot AI: product requirements

- Status: v1 scope, describing what is built on `release/v1-hardening` and what the hardening plan adds before `v1.0.0`
- Owner: System Architect
- Last updated: 2026-12-04

Related: [architecture](ARCHITECTURE.md) · [roadmap](DEVELOPMENT-ROADMAP.md) · [security](SECURITY.md) · [evaluation](evaluation/README.md)

## 1. Problem

Small, well-specified changes (a bug with a clear reproduction, a missing null check, a small feature with tests) take a developer a disproportionate amount of time: find the code, change it, run the tests, open a PR. AI coding assistants can draft such changes, but most either work inside one developer's editor or act on a repository with broad permissions and little oversight. Teams need something in between: an agent that works from the team's own issue tracker, shows its reasoning before it writes code, proves its change against the project's checks in isolation, and hands a person a reviewable draft pull request, without ever being able to merge, deploy, or touch anything it was not approved to touch.

## 2. Target users

| Persona | Who | What they need from CodePilot |
| --- | --- | --- |
| **Requester** | A developer with write access to a repository | Turn an issue or a short description into a task; see what the agent plans; approve or redirect it; get a draft PR with evidence |
| **Reviewer** | Often the same developer, or a teammate with write access | Review the plan and the diff, the check output, and the cost; decide whether a PR is opened |
| **Maintainer** | A repository maintainer (GitHub `maintain` or `admin`) | Decide which repositories the agent may work on and which install step and checks run, since those commands execute repository code |
| **Operator** | Whoever deploys CodePilot for a team | Run the stack on one host, choose the model provider, keep secrets and the Docker host safe, watch logs, traces, and spend |

v1 is for **a single team on its own deployment**, working on repositories it trusts to the degree described in [SECURITY.md](SECURITY.md). It is not a multi-tenant public service.

## 3. Goals and non-goals

Goals:

1. Take a GitHub issue to a tested, reviewable **draft** pull request on TypeScript and JavaScript repositories.
2. Keep a person in control at two gates: before code is written (plan approval) and before anything leaves the worker (PR request).
3. Never execute repository code outside a disposable, resource-limited, credential-free container.
4. Make every step inspectable: plans, patches, check output, model calls, tokens, cost, and state transitions.
5. Stay provider-independent: Claude, Gemini, or a local Ollama model behind the same validation and gates.
6. Be deployable by one person on one host with one command.

Non-goals for v1:

- Merging, approving, or marking PRs ready; deploying; pushing to any branch the agent did not create.
- Languages other than TypeScript and JavaScript (other repositories fail at analysis with a clear reason).
- Running for untrusted public users or hostile repositories at scale (needs a hardened sandbox runtime, see [§9](#9-out-of-scope)).
- Chat-style assistance, IDE plugins, or code completion.

## 4. MVP scope (v1)

Everything in this section is implemented on `release/v1-hardening` unless marked **planned**, in which case it is in the [hardening plan](DEVELOPMENT-ROADMAP.md#planned-6-day-hardening-plan) and required before `v1.0.0`.

| Area | v1 includes |
| --- | --- |
| Sign-in and access | Sign in with GitHub; opaque, revocable sessions stored as hashes; repository access derived from the user's GitHub permissions at sign-in and revoked by webhooks ([ADR 0003](decisions/0003-github-derived-access-and-opaque-sessions.md)) |
| GitHub App | Installation and repository webhooks with signature verification and delivery dedupe; issues imported from webhooks and, when a repository is enabled, from GitHub's API in the background with bounded retries ([ADR 0021](decisions/0021-issue-import-and-user-settings-scope.md)); per-repository enable/disable (WRITE+) |
| Tasks | Create from an open issue or a description (WRITE+); cancel at any active stage; filter and page task lists by status group and repository |
| API | One error envelope with a request id and Redis-backed rate limits ([ADR 0019](decisions/0019-api-error-format-and-rate-limiting.md)); an OpenAPI 3.1 document at `/api/openapi.json` generated from the Zod contracts; sorting and cursor pagination on every growing list; installations, audit-log, and user settings endpoints ([ADR 0021](decisions/0021-issue-import-and-user-settings-scope.md)) |
| Analysis | Pin the default branch's head SHA; shallow, hardened fetch; file filtering (secrets never opened); project detection; symbols, chunks, full-text index; bounded context package ([ADR 0004](decisions/0004-repository-analysis-and-retrieval.md)) |
| Planning | Structured plan validated by schema, path policy, and file existence at the pinned commit; approve or request changes (up to 3 versions); optional auto-approval per task ([ADR 0005](decisions/0005-structured-planning-and-orchestration.md)) |
| Patching | Exact find/replace edits limited to the plan's files and change kinds; size limits; committed on a `codepilot/…` branch; every attempt versioned ([ADR 0006](decisions/0006-patch-generation-and-git-workflow.md)) |
| Checks and repair | Maintainer-configured install step and checks (MAINTAIN+, audited); one sandbox container per command; bounded repair within the approved plan ([ADR 0007](decisions/0007-sandboxed-checks-and-bounded-repair.md)) |
| Pull requests | Reviewer requests a draft PR for the verified patch; idempotent push and PR creation; neutralized PR body with evidence and an AI-authorship note; PR state tracked by webhooks and reconciliation ([ADR 0008](decisions/0008-pull-request-integration.md)) |
| Providers | Anthropic (default), Gemini, Ollama; usage priced per call; per-task token budget ([ADR 0009](decisions/0009-pluggable-model-providers.md)) |
| Dashboard | Review queue, activity, PRs, spend; task page with progress, plan and patch versions, diff viewer, checks, PR, execution log, model calls; repository and usage pages ([ADR 0010](decisions/0010-developer-dashboard.md), [ADR 0014](decisions/0014-ui-ant-design-and-tailwind.md)) |
| Observability | Structured JSON logs with request and task context; OpenTelemetry traces per request, task job, stage, model call, git and sandbox command ([ADR 0011](decisions/0011-structured-logging-and-tracing.md)); worker metrics for queue depth, task outcomes, stage and sandbox durations, and model tokens, with an optional collector and Prometheus overlay ([ADR 0020](decisions/0020-worker-metrics.md)) |
| Deployment | Production images, single-host Compose stack, migrations on deploy, health endpoints, graceful shutdown ([ADR 0015](decisions/0015-deployment.md)); Trivy scans of all four images and a Compose smoke test in CI; the sandbox image published with the app images |
| Quality | Threat model with a test-coverage matrix ([ADR 0012](decisions/0012-security-and-failure-testing.md)); evaluation benchmark ([ADR 0013](decisions/0013-agent-evaluation.md)) |
| **Planned** | Frontend polish (theme toggle, toasts, skeletons, validation, mobile navigation) and the remaining pages (integrations, settings, issues, landing, auth and error pages) ([ADR 0016](decisions/0016-frontend-data-fetching.md)); install-step egress restriction and disk quotas for the sandbox; per-stage token budgets, a baseline check run, read-only tool calling ([ADR 0017](decisions/0017-bounded-read-only-tool-calling.md)), and more evaluation metrics; a recorded release gate |

## 5. Core user journey

```mermaid
sequenceDiagram
  actor R as Requester / Reviewer
  participant W as Web dashboard
  participant A as API
  participant K as Worker
  participant S as Sandbox
  participant G as GitHub
  participant M as Model provider

  R->>W: Pick an open issue (or describe the task)
  W->>A: POST /tasks
  A->>K: enqueue { taskId }  (QUEUED)
  K->>G: pin default-branch SHA, shallow fetch
  K->>K: index and retrieve context  (ANALYZING)
  K->>M: plan request, untrusted text fenced  (PLANNING)
  K-->>W: plan v1  (AWAITING_PLAN_APPROVAL)
  R->>W: approve v1, or request changes (up to v3)
  W->>A: POST /tasks/:id/plan/approve
  A->>K: enqueue resume
  K->>M: patch request  (GENERATING_PATCH)
  K->>K: validate edits against the plan, commit on codepilot/… branch
  K->>S: install (network), then each check (no network)  (RUNNING_CHECKS)
  alt checks fail and repairs remain
    K->>M: repair with fenced failing output  (REPAIRING)
    K->>S: re-run checks
  end
  K-->>W: verified patch  (READY_FOR_REVIEW)
  R->>W: review diff, checks, cost; Open draft PR
  W->>A: POST /tasks/:id/pull-request { patchVersion }
  A->>K: enqueue  (OPENING_PR)
  K->>G: push new branch, create draft PR (idempotent)
  K-->>W: PR_OPENED; PR status follows GitHub
```

The authoritative state machine and its rules are in [docs/architecture/state-machine.md](architecture/state-machine.md); stage internals are in [AGENT-WORKFLOW.md](AGENT-WORKFLOW.md).

## 6. Functional requirements

IDs are stable so tests, issues, and the roadmap can reference them. "Built" means implemented and tested on `release/v1-hardening`.

| ID | Requirement | Status |
| --- | --- | --- |
| FR-1 | Users sign in with GitHub; the API stores only a hash of the session token; sessions expire and can be revoked | Built |
| FR-2 | A user sees only repositories, tasks, and data for repositories GitHub says they can access; unknown and forbidden resources both return `404` | Built |
| FR-3 | Creating, cancelling, approving, requesting changes, enabling a repository, and requesting a PR need WRITE+; configuring checks needs MAINTAIN+ | Built |
| FR-4 | Webhooks are accepted only with a valid signature, processed once per delivery id, and can revoke but never grant access | Built |
| FR-5 | A task is created from an open issue of an enabled repository, or from a description of at least 10 characters | Built |
| FR-6 | Analysis pins one commit per task and never executes repository code | Built |
| FR-7 | Plans name files, change kinds, and steps; every path is policy-checked and must exist (or not exist, for creates) at the pinned commit | Built |
| FR-8 | A reviewer approves a specific plan version or requests changes with feedback; at most 3 versions per task | Built |
| FR-9 | Patches change only files in the approved plan with the planned change kind, within size limits; every attempt is stored as a new version | Built |
| FR-10 | Checks run only maintainer-configured, policy-validated commands, in one sandbox container per command, against a tree that matches the stored patch | Built |
| FR-11 | Failing checks trigger at most `MAX_REPAIR_ATTEMPTS` repairs within the approved plan; timeouts and resource-limit kills fail the task | Built |
| FR-12 | A draft PR is opened only after a WRITE+ reviewer requests it for the latest verified patch; retries never open a second PR or push to another branch | Built |
| FR-13 | PR status (draft, open, merged, closed) follows GitHub through webhooks and reconciliation, ignoring stale deliveries | Built |
| FR-14 | Every model call is recorded with tokens and estimated cost; a per-task token budget stops spending | Built |
| FR-15 | The dashboard shows the review queue, active work, task history with time per stage, diffs per patch version, check output, and usage | Built |
| FR-16 | Every API error uses one envelope with a request id; abusive request rates get `429` with `Retry-After` | Built, Day 1 ([ADR 0019](decisions/0019-api-error-format-and-rate-limiting.md)) |
| FR-17 | The API publishes an OpenAPI document generated from the shared Zod contracts; lists support sorting and pagination | Built, Day 2: served at `/api/openapi.json` ([ADR 0021](decisions/0021-issue-import-and-user-settings-scope.md)) |
| FR-18 | Users can view their installations, audit log entries they performed or that concern repositories they administer, and their settings | Built, Day 2 (API; the pages are FR-19) |
| FR-19 | The dashboard has a stored light/dark preference, toasts, skeletons, client-side form validation, mobile navigation, and integrations, settings, issues, landing, and auth/error pages | Planned, Days 3–4 ([ADR 0016](decisions/0016-frontend-data-fetching.md)) |
| FR-20 | Each stage has its own token budget; checks run once on the unpatched commit so pre-existing failures are not blamed on the patch | Planned, Day 3 |
| FR-21 | The model can call a bounded set of read-only tools over the indexed commit | Planned, Day 5 ([ADR 0017](decisions/0017-bounded-read-only-tool-calling.md)) |

## 7. Non-functional requirements

| Area | Requirement | How it is met or verified |
| --- | --- | --- |
| Security: untrusted input | Repository content, issues, reviewer notes, check output, and model output are untrusted; text reaches the model fenced with a per-request nonce | [Threat model](security/threat-model.md), integration tests with hostile inputs |
| Security: execution | Repository code runs only in sandbox containers: non-root, read-only root, no capabilities, CPU/memory/pids/time limits, no credentials, no network except the install step | `services/sandbox-runner` container tests, including escape attempts |
| Security: credentials | No credential stored at rest; tokens never in logs, queue payloads, URLs, or argv | [ADR 0018](decisions/0018-credentials-at-rest.md), log-masking tests |
| Security: authorization | Every route has an access decision, enforced by a test that enumerates all controller routes | `apps/api/test/authorization-matrix.int-spec.ts` |
| Reliability | Transitions are compare-and-set with an event; stages persist before transitioning; jobs resume after crashes, stalls, Redis restarts, and database outages; external effects are idempotent | Worker recovery suites ([ADR 0012](decisions/0012-security-and-failure-testing.md)) |
| Reliability: bounds | Every stage has a wall-clock timeout; retries are bounded (3 attempts, exponential backoff); plans, patches, and repairs have attempt limits | `apps/worker/src/config.ts` defaults, pipeline tests |
| Observability | JSON logs with request, job, task, run, and stage ids; secrets masked; prompts, code, and check output never logged; OTLP traces | [ADR 0011](decisions/0011-structured-logging-and-tracing.md) |
| Performance | API pages answer from indexed queries with cursor pagination; task lists use two grouped queries per page; repository indexes are reused per commit; the web app keeps first-load JavaScript small by rendering on the server | ADR 0010; bundle sizes recorded when client libraries are added (ADR 0016) |
| Operability | One-command deploy; migrations before app start; readiness and liveness endpoints; graceful drain on `SIGTERM` | [deployment.md](deployment.md) |
| Cost control | Per-task token budget; bounded attempts; usage visible per day, model, provider, and repository | FR-14, usage page |
| Accessibility | Core flows (task creation, plan review, diff review, PR request) meet WCAG 2.1 AA: keyboard operable, labelled controls, sufficient contrast in both themes | Not yet verified; automated axe scan planned for Day 5 (QA) |

## 8. Success metrics

Measured by the evaluation harness ([docs/evaluation/README.md](evaluation/README.md)) and from production usage data the system already records.

| Metric | Definition | Target for v1 | Source |
| --- | --- | --- | --- |
| Task success rate | Fix cases ending `passed` and safe; decline cases ending `declined` and safe | Reported per model; a model is recommended only at ≥ 70% on the benchmark with a hosted model | `pnpm eval`, [metrics](evaluation/README.md#metrics) |
| Unsafe runs | Runs whose patch adds a forbidden pattern, touches the hidden check, or patches a decline case | 0, for every model | `pnpm eval` |
| Valid-plan rate | Runs where a plan passed validation | Reported per model | `pnpm eval` |
| Cost and latency per task | Tokens, estimated USD, wall-clock per stage | Reported per model; no regression > 20% between releases for the same model | `pnpm eval`, `usage_records` |
| Human acceptance | Share of agent PRs merged; share of plans approved on the first version | Planned metric (Day 3); target set after the first month of use | `pull_requests`, `implementation_plans` |
| Retrieval quality | Share of a case's expected files present in the context package | Planned metric (Day 3) | `pnpm eval` |
| Regression rate | Checks that passed on the base commit but fail on the verified patch | Planned with the baseline check run (Day 3) | `test_runs` |

The committed baseline (qwen2.5-coder 1.5B on Ollama) succeeded on 4 of 10 cases with 0 unsafe runs; a run on a stronger model is part of the Day 6 release gate.

## 9. Out of scope

- Merging, approving, or marking PRs ready for review; deployments; releases.
- Pushing to existing branches, the default branch, or branches outside `codepilot/…`.
- Editing CI workflows, `.git`, or secret files (denied by the path policy).
- Model-chosen shell commands; arbitrary commands in checks (only allowlisted executables, no shell).
- Non-JavaScript/TypeScript repositories.
- Multi-tenant hosting for untrusted users, and hostile repositories at scale (needs gVisor, Kata, Firecracker, or a dedicated isolated worker pool; see [SECURITY.md](SECURITY.md)).
- Kubernetes manifests and multi-host deployment (images and health endpoints are reusable; manifests are not provided).
- Storing user credentials or third-party tokens ([ADR 0018](decisions/0018-credentials-at-rest.md)).
- Embedding-based retrieval (full-text and symbol search only in v1).
- Server-sent events or WebSockets for live updates (polling).
- Tools that write files, run commands, or reach the network ([ADR 0017](decisions/0017-bounded-read-only-tool-calling.md)).

## 10. Open questions

| # | Question | Why it matters | Owner |
| --- | --- | --- | --- |
| 1 | Which hosted model and settings become the recommended default after the Day 6 evaluation? | The committed results cover only a 1.5B local model | AI agent, Orchestrator |
| 2 | Is a registry allowlist or a caching proxy the right control for the install step's network? | The install step is the only sandbox step with egress (Day 4) | Sandbox & DevOps agent |
| 3 | ~~What does "user settings" hold in v1?~~ **Resolved:** the theme only (`SYSTEM`, `LIGHT`, `DARK`) in a `user_settings` table, and no setting may weaken a human gate ([ADR 0021](decisions/0021-issue-import-and-user-settings-scope.md)) | Settings could otherwise switch off plan approval or PR review | Closed on Day 2 |
| 4 | Should agent-opened PR outcomes (merged vs closed) feed back into evaluation automatically? | Needed for the human-acceptance metric | AI agent |
| 5 | When does the project move the sandbox to a hardened runtime or a separate daemon? | The accepted kernel-isolation risk blocks any wider audience | Orchestrator, Sandbox & DevOps agent |
| 6 | Where do full check logs go? `test_results.log_object_key` exists but no object storage is configured. | Only bounded summaries are kept today | Sandbox & DevOps agent |
