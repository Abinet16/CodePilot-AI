# Data model

Schema: `prisma/schema.prisma`. Migrations: `prisma/migrations/` (`init`, `auth_and_repository_access`, `repository_analysis`, `planning_and_runs`, `patch_attempts`, `sandbox_checks`, `pull_requests`, `api_completeness`).

```mermaid
erDiagram
  users ||--o{ sessions : holds
  users ||--o| user_settings : prefers
  github_installations ||--o{ repositories : contains
  users ||--o{ repository_access : "granted by GitHub"
  repositories ||--o{ repository_access : "visible to"
  repositories ||--o| repository_settings : configures
  repositories ||--o{ issues : has
  repositories ||--o{ repository_snapshots : "indexed at commit"
  repository_snapshots ||--o{ repository_files : contains
  repository_files ||--o{ code_chunks : split
  repository_files ||--o{ code_symbols : declares
  repositories ||--o{ agent_tasks : targets
  users ||--o{ agent_tasks : requests
  issues |o--o{ agent_tasks : drives
  agent_tasks ||--o{ agent_runs : attempts
  agent_tasks ||--o{ implementation_plans : versions
  agent_tasks ||--o{ patches : "attempts (versioned)"
  agent_runs ||--o{ patches : produces
  implementation_plans ||--o{ patches : "implemented by"
  patches |o--o{ test_runs : verified_by
  test_runs ||--o{ test_results : contains
  agent_tasks ||--o{ pull_requests : opens
  agent_tasks ||--o{ task_events : logs
  agent_tasks |o--o{ audit_logs : audits
  repositories |o--o{ audit_logs : "audited for"
  users |o--o{ audit_logs : performs
  users ||--o{ usage_records : consumes
  agent_runs ||--o{ usage_records : bills
  agent_runs |o--o{ implementation_plans : wrote
  users |o--o{ implementation_plans : reviews
```

## Integrity decisions

| Constraint | Why |
| --- | --- |
| `repositories.github_repo_id` unique | Repos are renamed and transferred; the numeric id is stable |
| `repository_access (user_id, repository_id)` primary key | One permission per user per repository, rebuilt from GitHub at sign-in ([ADR 0003](../decisions/0003-github-derived-access-and-opaque-sessions.md)) |
| `sessions.token_hash` unique | Lookup by hash; the raw token never touches the database |
| `repository_snapshots (repository_id, commit_sha)` unique | A commit is indexed once; concurrent indexers collapse to one row |
| `repository_files (snapshot_id, path)` unique | One row per path per indexed commit |
| `issues (repository_id, github_issue_number)` unique | Webhook redelivery and re-import must upsert, not duplicate |
| `agent_runs (task_id, attempt_number)` unique | One row per bounded attempt; retries can't collide |
| `agent_tasks (repository_id, branch_name)` unique | Two tasks can never push to the same branch (NULLs allowed until a branch is assigned) |
| `implementation_plans (task_id, version)` unique | Revisions append; earlier plans are kept. Reviews are a compare-and-set on `status = PROPOSED`, so a plan is approved or sent back exactly once |
| `patches (task_id, version)` unique | Patch attempts append; a repair never overwrites an earlier attempt, even when it reproduces the same diff (`diff_hash` is indexed, not unique) |
| `pull_requests (repository_id, github_pr_number)` unique | One row per real PR |
| `pull_requests.task_id` unique | A task opens at most one PR, however often OPENING_PR is retried |
| `idempotency_keys.key` primary key | Guards push/PR creation across retries and worker restarts (`open-pr:<task>:<patch>`, with the opened PR as its result) |
| `webhook_deliveries.delivery_id` primary key | GitHub's `X-GitHub-Delivery` dedupes redelivered webhooks |
| `user_settings.user_id` unique | One settings row per user, created on the first save and deleted with the user (`ON DELETE CASCADE`) |
| `audit_logs.repository_id` foreign key, `ON DELETE SET NULL` | An entry stays readable as history if its repository row ever goes; repositories are soft-removed today, so this is a backstop |

- `agent_tasks.base_sha` and `patches.base_sha` record exactly which commit was analyzed and patched.
- `repository_settings` holds the maintainer-configured `install_command` (nullable) and ordered `checks` (`CheckProfile[]`), with `updated_by` and `updated_at`. Both are validated by the command policy before save and again before every run.
- `test_runs` is one verification of one patch version (`patch_id`), with the sandbox image, a status (`PASSED`, `FAILED`, `ERRORED`, `TIMED_OUT`), and an `error` when it could not complete. `test_results` has one row per command (`position`, `profile_id`, `kind`, `command`, `status`, `exit_code`, `duration_ms`); `(test_run_id, position)` is unique.
- `test_results.output_summary` is bounded, stripped of terminal escapes, and secret-masked (`output_truncated` says when it was cut); full logs will go to object storage via `log_object_key`.
- No credential or token column exists anywhere. Session tokens are stored only as SHA-256 hashes; GitHub user tokens are never stored; installation tokens are minted on demand and held in memory only.
- Repositories leaving an installation are soft-removed (`removed_at`) and disabled, so task history is preserved.
- `repository_snapshots`, `repository_files`, `code_chunks`, and `code_symbols` are **derived, versioned** data keyed by commit, safe to drop and rebuild. A snapshot and all its rows are written in one transaction; only the newest `SNAPSHOTS_TO_KEEP` per repository are kept.
- `code_chunks.search_vector` is a generated column, `to_tsvector('simple', search_text)`, with a GIN index. `search_text` holds normalized identifier terms (`getUserById` → `getuserbyid get user by id`), so code identifiers and plain-language task descriptions meet. Embeddings remain an optional later addition.
- `agent_tasks.analysis` stores the `ContextPackage` (pinned SHA, project profile, ranked snippets with line ranges) handed to planning. It is validated against the shared schema on write and again on read.
- `agent_runs` has one row per model call: the `stage` that made it, the requested `model`, `token_usage` (input, output, cache write, cache read), and the `error` if it failed. Attempt numbers count across stages and queue retries.
- `usage_records` has one row per **billed** call, linked to its run, priced at the model that actually answered (server-side fallback can change it) using `MODEL_PRICING` in `agent-core`. `input_tokens` includes cached input. The task token budget is checked against these rows.
- `patches` stores each attempt: the approved plan it implements (`plan_id`), the run that wrote it, `base_sha`, the task `branch_name`, the local `commit_sha`, the `tree_sha`, the unified diff (`patch_content`, `--binary --full-index`) and its SHA-256, per-file stats (`files`), and `unchanged_plan_files`. The commit is never pushed from here. Applying the diff to `base_sha` must reproduce `tree_sha`, which is how later stages rebuild the workspace.
- `implementation_plans.plan_json` is validated against `ImplementationPlanSchema` before insert and again on read; a plan that no longer validates is withheld from the API. `status` is `PROPOSED`, `APPROVED`, or `CHANGES_REQUESTED`, with `feedback`, `reviewed_by`, and `reviewed_at` recording the human review.
- `pull_requests` links the PR to its task, repository, and the patch version that was pushed, with `branch_name`, `base_branch`, and `head_sha`. `status` (`DRAFT`, `OPEN`, `CLOSED`, `MERGED`), `merged_at`, and `closed_at` follow GitHub; `github_updated_at` is GitHub's own timestamp for the stored state, so older webhook deliveries are ignored; `last_synced_at` drives reconciliation.

## API completeness migration (`20261204000000_api_completeness`)

Added on Day 2 of the hardening plan for issue import, user settings, the audit-log read endpoint, and list sorting.

**Enums**

| Enum | Values | Used by |
| --- | --- | --- |
| `IssueSyncStatus` | `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED` | `repositories.issues_sync_status` |
| `GithubAccountType` | `USER`, `ORGANIZATION`, `ENTERPRISE` | `github_installations.account_type` |
| `Theme` | `SYSTEM`, `LIGHT`, `DARK` | `user_settings.theme` |

**Tables and columns**

- `user_settings` (`id`, `user_id` unique, `theme` default `SYSTEM`, `created_at`, `updated_at`): per-user preferences. Theme is the only setting; no setting may weaken a human gate ([ADR 0021](../decisions/0021-issue-import-and-user-settings-scope.md)). `GET /me/settings` returns the defaults without writing a row until the first `PATCH`.
- `repositories.issues_sync_*`: the state of the repository's open-issue import. **The row is the job** ([ADR 0021](../decisions/0021-issue-import-and-user-settings-scope.md)): there is no queue entry; a run is claimed with a compare-and-set on these columns.

  | Column | Meaning |
  | --- | --- |
  | `issues_sync_status` | `IssueSyncStatus`; null until the repository is first enabled |
  | `issues_synced_at` | When the last successful import finished |
  | `issues_sync_started_at` | When the current or last run was claimed; a `RUNNING` claim older than 10 minutes may be taken over |
  | `issues_sync_attempts` | Failed runs since the last success (default 0); automatic retries stop at 5 |
  | `issues_sync_retry_at` | Earliest automatic retry of a `FAILED` import; null once retries are exhausted |
  | `issues_sync_error` | A fixed, safe reason (status and endpoint class); never a response body or credential |
  | `issues_sync_imported` | Open issues imported by the last successful run |

- `issues.github_updated_at`: GitHub's `updated_at` for the stored state. The import and the `issues` webhook write through one upsert that only overwrites a row with state at least as new, compared inside the `INSERT … ON CONFLICT` statement. `issues.updated_at` is set to GitHub's update time when it is known (else the time of writing), so `IssueSummary.updatedAt` in the API, and the `updatedAt` issue sort, mean GitHub's last update when known.
- `github_installations.account_type`: `GithubAccountType`, from the installation's `account.type` at sign-in sync or the `installation` webhook; null for rows written before it was recorded.
- `agent_tasks.last_event_at` (not null, default now): the task's last activity, used for `GET /tasks?sort=updatedAt`. It is **maintained by the database, not by application code**: two triggers defined in the migration SQL (they are not visible in `schema.prisma`) keep it right for every writer (API, worker, webhooks):
  - `agent_tasks_init_last_event_at` (`BEFORE INSERT` on `agent_tasks`) sets it to `created_at`;
  - `task_events_touch_task` (`AFTER INSERT` on `task_events`) moves it forward to the new event's `created_at`, never backward.

  The migration backfilled it from each task's newest event. A schema change that recreates `agent_tasks` or `task_events` must keep both triggers.
- `audit_logs.repository_id` (nullable foreign key to `repositories`): the repository an entry is about, written by `AuditService` from Day 2 on, so repository admins can read it (`GET /audit-logs`). Existing rows were backfilled through their task's repository, then through `metadata.repositoryId` where the API had recorded it. Installation-level webhook entries have none.

**Indexes** (besides the unique `user_settings.user_id`)

| Index | Serves |
| --- | --- |
| `agent_tasks (repository_id, created_at)` | Task lists filtered by repository, sorted by creation |
| `agent_tasks (repository_id, last_event_at)` | Task lists filtered by repository, sorted by last activity |
| `audit_logs (repository_id, created_at)` | Audit entries about a repository, newest first |
| `issues (repository_id, state, updated_at)` | Open issues of a repository, sorted by GitHub's last update |
| `pull_requests (created_at)` | The dashboard's recent pull requests |
| `task_events (created_at)` | The dashboard's recent activity |
