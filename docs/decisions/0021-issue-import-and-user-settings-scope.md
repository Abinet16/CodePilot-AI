# ADR 0021: Issue import in the API, the scope of user settings, and the OpenAPI document

- Status: Accepted (implemented by the Backend agent on Day 2 of the hardening plan; recorded by the System Architect)
- Date: 2026-12-04
- Resolves: [PRD open question 3](../PRD.md#10-open-questions) (what user settings hold in v1)
- Deviates from: the roadmap's D2-C ("a queued job") and D2-A (OpenAPI "served at `/api/docs`"), see below

## Context

Day 2 of the hardening plan added three things that needed an architectural decision:

1. **Issue backfill on enable (D2-C).** Until Day 2, issues reached the database only through the `issues` webhook, so issues opened before the GitHub App was installed could not start a task. The roadmap asked for a backfill that runs outside the request path, as "a queued job", is idempotent, skips pull requests, is bounded, never grants access, and loses to newer webhook updates.
2. **User settings (D2-D).** There was no settings table, and nothing had said what a setting may control. A setting that could, for example, turn on automatic plan approval or automatic pull requests for every task would weaken the human gates the product depends on ([PRD](../PRD.md) goal 2, [ADR 0005](0005-structured-planning-and-orchestration.md), [ADR 0008](0008-pull-request-integration.md)).
3. **The OpenAPI document (D2-A).** The roadmap named `/api/docs` as its path and asked for generation from the Zod contracts with a drift check.

The worker consumes BullMQ queues for agent tasks (`QUEUES.AGENT_TASKS`) and PR reconciliation (`QUEUES.MAINTENANCE`). It holds the model keys and the Docker socket; the API holds the GitHub App key and already calls GitHub's REST API for sign-in and installation sync.

## Decision

### 1. Issue import runs inside the API; the repository row is the job

`IssueSyncService` (`apps/api/src/github/issue-sync.service.ts`, provided and exported by `GithubModule`) imports a repository's open issues when it is enabled (`PATCH /repositories/:id`) and when a WRITE+ user asks (`POST /repositories/:id/issues/sync`, `202`). It runs in the API process, after the response, instead of as a BullMQ job.

- **Durable state on the row.** The `repositories.issues_sync_*` columns ([data model](../architecture/data-model.md#api-completeness-migration-20261204000000_api_completeness)) record whether an import is `PENDING`, `RUNNING`, `SUCCEEDED`, or `FAILED`, when it started and finished, how many attempts failed, when the next retry is due, a safe error reason, and how many issues were imported. Nothing about the import lives only in memory or in Redis.
- **Compare-and-set claim.** A run starts with one `UPDATE … WHERE` that moves an eligible row (enabled, not removed, installation `ACTIVE`) from `PENDING`, due `FAILED`, or expired `RUNNING` to `RUNNING` with a new `issues_sync_started_at`. Only the replica whose update matched runs; the others get "skipped". A run records its result only while it still owns the claim (same `issues_sync_started_at`), so a run that was taken over cannot overwrite the newer one.
- **Takeover of interrupted runs.** A `RUNNING` claim older than 10 minutes (`ISSUE_SYNC_LEASE_MS`), left by a crash or restart, may be claimed again.
- **Bounded retries.** A failure leaves the repository enabled and the import `FAILED`. Automatic retries wait 1, 4, 16, and 64 minutes, or as long as GitHub asks when it rate-limits the call (`Retry-After`, or the primary limit's reset time, capped at an hour). After 5 attempts (`ISSUE_SYNC_MAX_ATTEMPTS`) only a person can retry with `POST …/issues/sync`, which resets the count.
- **Periodic sweep.** Every `ISSUE_SYNC_SWEEP_SECONDS` (default 60; `0` turns it off), and once at startup, each API replica looks for pending, due, and interrupted imports and runs up to 10 of them one after another, so a sweep never floods GitHub and work left by a stopped process resumes.
- **Bounded listing.** Newest updates first, 100 per page, at most `ISSUE_SYNC_MAX_ISSUES` (default 1000, at most 10 000) issues; pull requests are skipped; next-page links are followed only on `https://api.github.com/` (`nextLink` in `@codepilot/github`).
- **One write path shared with webhooks.** The import and the `issues` webhook both write through `upsertIssues` (`apps/api/src/github/issue-upsert.ts`), keyed on `(repository_id, github_issue_number)`. A row is overwritten only by state with a GitHub `updated_at` at least as new as the stored one, compared inside the `INSERT … ON CONFLICT` statement, so a slow import never rolls back a newer webhook and a late webhook never rolls back a newer import.
- **No new privileges.** The import writes issues only. It uses the installation token the API already mints, never grants access, and stores error reasons built from the status and endpoint class, never response bodies or headers.

**Why not a BullMQ job.** The worker is deliberately focused on agent tasks: its concurrency, stage timeouts, metrics, and shutdown drain are sized for the pipeline, and it does not otherwise need to list issues. A queued job would have put GitHub issue listing (and the API's GitHub App duties) into the worker, or required a third queue and consumer for a small, idempotent, bounded operation whose state the dashboard needs to show anyway. Keeping the state on the repository row gives one place to read it (`issueSync` on every `RepositorySummary`), survives restarts without Redis persistence, and needs no new process.

### 2. User settings hold the theme only, and can never weaken a human gate

`user_settings` has one row per user, created on the first `PATCH /me/settings`; `GET /me/settings` returns the defaults until then. v1 stores one setting, `theme` (`SYSTEM`, `LIGHT`, `DARK`), which only changes how the dashboard looks.

No user setting may weaken a human gate: nothing a user saves can skip plan approval, open or mark ready a pull request, approve, merge, raise budgets, or change which commands run. The request schema is strict (`UpdateUserSettingsRequestSchema`), so unknown fields, including attempts to send such settings, are `400`. Adding a setting means changing the shared contract and the table, which needs Architect review; a setting that touches a gate needs a new ADR. The existing per-task `requirePlanApproval` flag on task creation is unchanged and is not a user setting.

### 3. OpenAPI is served at `/api/openapi.json` and generated from the Zod contracts

The API serves an OpenAPI 3.1 document at `GET /api/openapi.json` (public, default rate limit) instead of `/api/docs`: the path says what it returns, and no interactive documentation page is served. The same document is committed as `docs/api/openapi.json` and regenerated with `pnpm --filter @codepilot/api openapi`.

- The document is built in `apps/api/src/openapi/` from the response and request schemas in `@codepilot/contracts`, converted with zod 4's `z.toJSONSchema` (`unrepresentable: "throw"`, so a schema that cannot be described fails the build instead of being silently dropped), plus a route table that names each operation's schemas, auth, rate-limit policy, and error statuses. There is no second, hand-written description of the API.
- **Drift tests.** `apps/api/src/openapi/document.spec.ts` fails when the committed `docs/api/openapi.json` differs from the generated document, when generation is not deterministic, when a route lacks an operation or the `ApiError` envelope, or when a `$ref` does not resolve. `apps/api/test/openapi.int-spec.ts` fails when the documented routes differ from the routes Nest serves (including their rate-limit policy and session guard), and checks that real responses validate against the documented schemas.

## Consequences

- Enabling a repository makes its existing open issues available for tasks within seconds, with the import's state and errors visible on the repository; the request does not wait for GitHub.
- Each API replica runs a sweep timer and may make GitHub REST calls in the background. The compare-and-set claim and the 10-per-sweep batch keep the load bounded; `ISSUE_SYNC_SWEEP_SECONDS=0` turns the sweep off (imports then run only when requested, and interrupted runs wait for the next request).
- Import work is not visible in the worker's queue metrics ([ADR 0020](0020-worker-metrics.md)); it is visible in the API's logs and on the repository row.
- An API shutdown waits for in-flight imports (`onModuleDestroy`); a run cut off by a crash is taken over after the 10-minute lease.
- **Known gap: closed or deleted issues are not reconciled without webhooks.** The import lists open issues only and never removes rows, so an issue closed or deleted on GitHub while no webhook arrived stays open in CodePilot until a webhook for it arrives. Creating a task from it still needs the issue to be open in the database; the task would work from stale text.
- **Known gap: a delete webhook during an import can let the import re-create the issue.** The `issues.deleted` webhook deletes the row; an import that listed the issue before the deletion then inserts it again, because there is no row (and no tombstone) to compare `updated_at` against. The issue disappears again only on a later webhook for it.
- Both gaps are in the roadmap's follow-ups ([DEVELOPMENT-ROADMAP.md](../DEVELOPMENT-ROADMAP.md#follow-ups-from-day-1-and-day-2)).
- User settings cannot be used to weaken safety, so the settings page (D4-A) needs no extra authorization beyond the session. Any future preference that changes behaviour rather than appearance starts with a review of this rule.
- The OpenAPI document is public. It discloses route shapes, parameters, and schemas, not data, and every route still enforces its own access rule; this is accepted in the [threat model](../security/threat-model.md).
- Clients and tools look for `/api/openapi.json`; the roadmap's `/api/docs` path does not exist. Changing a contract without regenerating `docs/api/openapi.json` fails the unit tests.
