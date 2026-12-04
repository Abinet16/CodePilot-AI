# API contracts

The REST API is served under `/api`. Browsers and GitHub webhooks reach it through the dashboard origin, which proxies `/api/*` to the API, so session cookies are first-party.

This page is an index. The canonical sources:

| Topic | Source |
| --- | --- |
| Every route: method, path, auth and permission, request body, response type, status codes | [api/endpoints.md](api/endpoints.md) |
| Shared request, response, and queue types with their Zod schemas | [`packages/contracts/src/`](../packages/contracts/src) (`api.ts`, `dashboard.ts`, `repositories.ts`, `plan.ts`, `patch.ts`, `checks.ts`, `pull-request.ts`, `analysis.ts`, `queue.ts`, `task-status.ts`) |
| GitHub App permissions, webhook events, callback URLs | [api/github-app-setup.md](api/github-app-setup.md) |
| Which route requires which access, enforced over every controller route | [`apps/api/test/authorization-matrix.int-spec.ts`](../apps/api/test/authorization-matrix.int-spec.ts) |
| Error envelope and rate limiting | [ADR 0019](decisions/0019-api-error-format-and-rate-limiting.md) (being implemented in the hardening plan) |
| How the web app calls the API | [ADR 0010](decisions/0010-developer-dashboard.md), [ADR 0016](decisions/0016-frontend-data-fetching.md) |

## Conventions

- **Contracts are shared, not duplicated.** Request bodies are validated with Zod schemas from `@codepilot/contracts` (`ZodBodyPipe`); the web app imports the same types. A change to a shared type is a contract change and needs Architect review.
- **Strict bodies, JSON only.** Unknown fields are rejected; non-JSON request bodies get `415` before parsing.
- **Invisible is not found.** A resource the user cannot access returns `404`, exactly like one that does not exist.
- **Human gates name versions.** Approvals and PR requests name the plan or patch version the reviewer saw and are compare-and-sets: a stale or second request gets `409`.
- **Lists use opaque cursors** (`{ items, nextCursor }`), newest first.
- **Queue payloads carry ids only** (`{ taskId }`), never credentials or content.
- **Planned:** an OpenAPI document generated from the Zod contracts, and sorting on lists ([roadmap](DEVELOPMENT-ROADMAP.md#day-2)).
