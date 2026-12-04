# API endpoints

All routes are under `/api`. The browser reaches them through the dashboard origin (`WEB_ORIGIN/api/*`, proxied by Next.js), so cookies are first-party.

## Authentication

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/auth/github/login?returnTo=/path` | none | Sets a 10-minute `cp_oauth_state` cookie and redirects to GitHub. `returnTo` must be a same-origin path, otherwise `/` is used. |
| GET | `/auth/github/callback` | state cookie | Verifies `state`, exchanges the code, upserts the user, syncs repository access, sets `cp_session`, and redirects to `WEB_ORIGIN + returnTo`. `?error=` from GitHub redirects to `/?login=denied`. |
| POST | `/auth/logout` | optional | Revokes the session server-side and clears the cookie. `204`. |
| GET | `/auth/me` | session | `CurrentUser` |

Session cookie: `cp_session`, `HttpOnly`, `SameSite=Lax`, `Secure` when `WEB_ORIGIN` is https, expiring after `SESSION_TTL_HOURS`. Only its SHA-256 hash is stored.

## GitHub

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/github/install` | session | Redirects to the app's installation page on GitHub |
| GET | `/github/setup` | none | GitHub's post-install Setup URL. Ignores `installation_id` and re-runs login to re-sync access. |
| POST | `/github/webhooks` | HMAC signature | Verifies `X-Hub-Signature-256`, dedupes by `X-GitHub-Delivery`, and returns `{ "outcome": "processed" \| "ignored" \| "duplicate" }` |

Handled events: `ping`, `installation` (created, deleted, suspend, unsuspend), `installation_repositories` (added, removed), `issues` (all actions; pull requests ignored), `repository` (renamed, transferred, edited, privatized, publicized).

## Repositories

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/repositories` | session | `RepositorySummary[]` the user can access on GitHub |
| GET | `/repositories/:id` | session | `RepositoryDetail`: the summary plus the latest indexed commit (language, package manager, test frameworks, file count), whether checks are configured, open issue count, task counts per status group, and the 5 newest tasks. `404` without access. |
| GET | `/repositories/:id/issues` | session | Open `IssueSummary[]` imported via webhooks (newest first, max 100). `404` without access. |
| GET | `/repositories/:id/checks` | session | `RepositoryChecksResponse`: the saved install step and ordered checks (`configured`, or `null`), a `suggested` configuration from the latest indexed commit's package.json script names, who changed it last, and `canEdit`. `404` without access. |
| PUT | `/repositories/:id/checks` | session, MAINTAIN+ | Body `RepositoryChecks` (strict): `{ install: CommandProfile \| null, checks: CheckProfile[] }` (1–10 checks). Validated by the command policy: allowlisted executables, no shell metacharacters, timeouts up to 15 minutes, unique ids, and an install step that is `npm|pnpm|yarn install|ci` with `--ignore-scripts` or `--mode=skip-build`. `400` with the policy message, `403` below MAINTAIN, `404` without access. Audited as `repository.checks_updated`. |
| PATCH | `/repositories/:id` | session, WRITE+ | Body `{ "enabled": boolean }` (strict). Returns `404` if the user has no access (existence is not revealed), `403` below WRITE, and `409` when enabling under an inactive installation. |

## Tasks

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| POST | `/tasks` | session, WRITE+ | Body `{ repositoryId, issueId?, description?, requirePlanApproval? }` (strict; an issue or a description of 10+ characters is required). Creates a `QUEUED` task and enqueues `{ taskId }`. `404` without access or for an issue from another repository, `403` below WRITE, `409` if the repository is not enabled, its installation is inactive, or the issue is closed, `503` if the queue is unavailable (the task is marked `FAILED`). Returns `TaskDetail` (`201`). |
| GET | `/tasks?repositoryId=&group=&cursor=&limit=` | session | `TaskPage` `{ items, nextCursor }`: tasks on repositories the user can access, newest first. `group` is a status group (`review`, `active`, `done`, `failed`, `cancelled`); `limit` is 1–100 (default 25); `cursor` is the previous page's opaque `nextCursor`. Each item adds its `group`, last activity (`updatedAt`), PR (`number`, `url`, `status`), and estimated cost. Unknown parameters, groups, or malformed cursors are `400`. |
| GET | `/tasks/:id` | session | `TaskDetail`: status, pinned `baseSha`, the `analysis` context package once ANALYZING completes, every plan version (`plans`, oldest first), every patch attempt (`patches`, oldest first, without diffs), every sandbox verification with per-check results (`checks`), the draft PR once opened (`pullRequest`, kept current by webhooks and reconciliation), model calls (`runs`), token and cost totals (`usage`), and the event history. A stored plan that no longer validates is returned with `plan: null`. `404` without access. |
| GET | `/tasks/:id/patches/:version` | session | `PatchDetail`: one patch attempt with its unified `diff` against `baseSha`, plus the commit, tree, branch, per-file stats, and planned files left unchanged. The task detail lists every attempt in `patches` without diffs. `404` without access or for an unknown version, `400` for a non-numeric version. |
| POST | `/tasks/:id/pull-request` | session, WRITE+ | Body `{ "patchVersion": n }` (strict). The human gate before anything leaves the worker: moves `READY_FOR_REVIEW → OPENING_PR` and enqueues the job that pushes patch `n` to its `codepilot/…` branch and opens a **draft** PR. `409` if the task is not ready for review or `n` is not the latest verified patch (compare-and-set, so a second click gets `409`), `503` if the queue is unavailable. Audited as `pull_request.requested`. |
| POST | `/tasks/:id/cancel` | session, WRITE+ | Compare-and-set to `CANCELLED` from any active status and drop waiting jobs; a running job notices within `CANCELLATION_POLL_MS` and aborts its model call. `409` if the task already finished or changed concurrently. |
| POST | `/tasks/:id/plan/approve` | session, WRITE+ | Body `{ "version": n }` (strict). Approves the plan awaiting review, moves the task `AWAITING_PLAN_APPROVAL → GENERATING_PATCH`, and enqueues it. `409` if the task is not awaiting approval or `n` is not the version under review (both checked with compare-and-set, so a second reviewer gets `409`), `503` if the queue is unavailable (the task is marked `FAILED`). Audited as `plan.approved`. |
| POST | `/tasks/:id/plan/request-changes` | session, WRITE+ | Body `{ "version": n, "feedback": string }` (strict, feedback 10–4000 characters). Marks the plan `CHANGES_REQUESTED`, moves the task back to `PLANNING`, and enqueues it; the worker writes version `n + 1` with the feedback. `409` as for approve, or when `n` is already the last allowed version (3). Audited as `plan.changes_requested`. |

A task the user cannot see is reported as `404`, exactly like a task that does not exist.

## Dashboard and usage

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/dashboard` | session | `DashboardResponse`: task counts per status group, the review queue (tasks awaiting plan approval or PR review, oldest first, max 10), the 10 newest tasks, PR counts by status, visible and enabled repositories, and the user's model usage over the last 30 days. Built from the same visibility rule as `/tasks`. |
| GET | `/usage?days=` | session | `UsageReport` for the signed-in user's own model calls over `days` (1–90, default 30) whole UTC days: totals, one entry per day (empty days included), and breakdowns by model, provider, and repository. Costs are list-price estimates. |

## Errors

Every error response, from any route or from the middleware in front of them, has the same JSON body (`ApiError` in `@codepilot/contracts`):

```json
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "Invalid request body",
  "issues": [{ "path": "description", "message": "Too small: expected string to have >=10 characters" }],
  "requestId": "3f0b1d1e-9a43-4c1e-8f7d-0c5c2b8a9e11"
}
```

- `error` is the HTTP reason phrase for `statusCode`; `message` is a single string that is safe to show to a user.
- `issues` appears only on request validation failures (`400`): `path` is the dotted path into the body or query (`""` for the whole value).
- `requestId` equals the `x-request-id` response header and appears on every server log line for the request. Quote it when reporting a problem. A caller may send its own `x-request-id` (8–128 characters of `[A-Za-z0-9._-]`); anything else is replaced.
- Malformed JSON is a `400` with the fixed message `Malformed JSON in request body`; the body is never echoed back.
- An unexpected failure is a `500` with the message `Internal server error`. Its details (stack, SQL, error text) are logged with the request id and never sent.

## Rate limits

Requests are counted per **user** when they carry a valid session cookie, and per **client IP** otherwise (an invalid or revoked cookie counts as anonymous). IPv6 clients are grouped by /64. Counters are fixed windows of `RATE_LIMIT_WINDOW_SECONDS` (default 60) stored in Redis, so they hold across API replicas.

| Routes | Limit per window (default) | Variable |
| --- | --- | --- |
| `GET /auth/github/login`, `GET /auth/github/callback` (one shared counter) | 20 | `RATE_LIMIT_AUTH` |
| `POST /tasks` | 20 | `RATE_LIMIT_TASK_CREATE` |
| `POST /tasks/:id/plan/approve`, `POST /tasks/:id/plan/request-changes`, `POST /tasks/:id/pull-request` (one shared counter) | 30 | `RATE_LIMIT_TASK_ACTIONS` |
| `POST /github/webhooks` (per IP: GitHub's delivery addresses vary, and the signature is the real control) | 600 | `RATE_LIMIT_WEBHOOKS` |
| `GET /health`, `GET /health/live` | not limited (probed by orchestrators) | |
| Every other route (one shared counter) | 300 | `RATE_LIMIT_DEFAULT` |

A route with its own limit is counted only against that limit, not also against the default one. Responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` (seconds). Over the limit, the API answers `429` with a `Retry-After` header (seconds until the window resets) and the error envelope, e.g. `"message": "Too many requests. Try again in 42 seconds."`. Requests are counted before validation, so invalid ones count too.

If Redis is unreachable or does not answer within 500 ms, requests are **allowed** (rate limiting fails open) and a warning is logged at most once a minute. `RATE_LIMIT_ENABLED=false` turns limiting off.

**Client IPs behind a proxy.** By default the API ignores `X-Forwarded-For` and uses the connecting address, so a client cannot choose its own IP. Behind proxies, set `TRUST_PROXY` to the number of proxy hops in front of the API (or a comma-separated list of proxy addresses, subnets, or `loopback`/`linklocal`/`uniquelocal`); `true` is refused. In the Compose stack every request reaches the API through the web container, which passes on the `X-Forwarded-For` it received, so without `TRUST_PROXY` all anonymous traffic shares one counter: set `TRUST_PROXY=1` there, and make sure the TLS proxy in front of the web container overwrites or appends to `X-Forwarded-For` (Caddy, and nginx with `$proxy_add_x_forwarded_for`, do).

## Status codes

| Code | Meaning |
| --- | --- |
| 400 | Invalid body, query, UUID, OAuth state, or missing webhook headers; malformed JSON |
| 403 | Authenticated, but below the GitHub permission the action needs |
| 404 | Not found, not visible to this user, or no such route |
| 409 | Conflicts with current state (repository disabled, installation inactive, task already finished, plan not under review, revision limit reached, patch not the verified one under review) |
| 401 | No/expired/revoked session, or bad webhook signature |
| 413 | Request body over 5 MB |
| 415 | A request body that is not `application/json` |
| 429 | Rate limit exceeded; see `Retry-After` |
| 500 | Unexpected server error (details only in the server log, under the request id) |
| 502 | GitHub API call failed during login |
| 503 | GitHub App not configured on this server (development only), the task queue is unavailable, or the database is unreachable |
