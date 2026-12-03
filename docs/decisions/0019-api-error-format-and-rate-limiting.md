# ADR 0019: API error format and rate limiting

- Status: Accepted (implemented by the Backend agent on Day 1 of the hardening plan)
- Date: 2026-12-03

## Context

The API has no global exception filter. Errors leave through Nest's default handler, so their shape depends on where they were thrown:

- `HttpException`s raised by services and guards produce Nest's default body (`{ statusCode, message, error }`), with `message` sometimes a string and sometimes an array.
- The Zod body pipe (`apps/api/src/common/zod-body.pipe.ts`) throws a `400` whose body is `{ message, issues: [{ path, message }] }`, without `statusCode` or `error`.
- Unexpected errors become a generic `500` from Nest's default handler. That is safe today, but it depends on every route letting such errors through untouched, and no test pins it down.
- `requestContext` (`apps/api/src/common/logging.ts`) already echoes the request id in the `x-request-id` header, but error bodies do not carry it, so a user's error report (often a screenshot) cannot be matched to the log lines.

The web app parses each of these differently (ADR 0016 needs one shape). There is also no rate limiting: a signed-in user can create tasks, which cost model tokens and sandbox time, as fast as the API accepts them, and the unauthenticated sign-in and webhook routes accept unlimited requests.

## Decision

1. **One error envelope for every non-2xx response**, defined as `ApiError` in `@codepilot/contracts` (with its Zod schema) so the web app and tests share it:

   ```ts
   interface ApiError {
     statusCode: number;   // the HTTP status, repeated in the body
     error: string;        // the status's reason phrase, e.g. "Conflict"
     message: string;      // one human-readable sentence, safe to show
     issues?: Array<{ path: string; message: string }>; // validation failures only
     requestId: string;    // the request's x-request-id, also in every log line
   }
   ```

2. **A global exception filter produces it.**
   - `HttpException`s keep their status. Their message is normalized to one string; Zod validation failures put each problem in `issues` with a dotted `path`.
   - Anything else (Prisma, GitHub client, Redis, programming errors) becomes `500` with the fixed message `"Internal server error"`. The error, its stack, and its cause are logged with the request id (masked by the logger as usual, ADR 0011) and never put in the response.
   - The filter never changes status codes the API already documents (`400`, `401`, `403`, `404` for invisible resources, `409`, `415`, `502`, `503`), so existing clients and the authorization matrix keep working. The `x-request-id` header stays on every response, as today.
   - Responses written before routing use the same envelope: the JSON-only middleware (`apps/api/src/common/json-only.ts`) writes its `415` body itself and is updated to include `requestId`, and body-parser failures (malformed JSON, the 5 MB limit) are mapped by the filter.
   - Redirect routes (`/auth/github/login`, `/auth/github/callback`, `/github/install`, `/github/setup`) keep their redirects; only their error responses use the envelope.
3. **Redis-backed rate limiting**, shared by all API replicas through the Redis the API already uses for the queue.
   - Key: the user id when the request carries a valid session, otherwise the client IP. In the Compose deployment requests arrive through the web server's `/api` proxy and the operator's TLS proxy, so the client IP is taken from `X-Forwarded-For` only when a trusted-proxy setting says how many hops to trust; without it the socket address is used.
   - Fixed or sliding window counters with an expiry, incremented atomically (a single `INCR` + `EXPIRE` or a Lua script).
   - Stricter limits on the expensive or abusable routes: sign-in (`/auth/github/login`, `/auth/github/callback`, per IP), task creation (`POST /tasks`), plan approval and change requests (`POST /tasks/:id/plan/*`), and PR requests (`POST /tasks/:id/pull-request`), per user. A default limit applies to every other route.
   - A generous limit on `POST /github/webhooks`, per IP. GitHub delivers from a changing set of addresses, so this limit only stops floods; the HMAC signature remains the primary control, and a rejected delivery is retried by GitHub.
   - Health endpoints (`/health`, `/health/live`) are exempt, so orchestrators and the web container's start condition never get throttled.
   - Over the limit: `429` with a `Retry-After` header (seconds) and the `ApiError` envelope.
   - Limits are configuration (environment variables with defaults in `apps/api/src/config.ts`), so an operator can tune them without a release.
   - If Redis is unreachable the limiter fails open and logs a warning: requests are served, and `/health` already reports Redis as down.

## Consequences

- Clients get one predictable error shape with a request id they can report. The web app's typed client (ADR 0016) and the Playwright fixture API adopt it.
- No internal error text reaches clients. Debugging a `500` means finding the request id in the logs.
- `ApiError` is a shared contract change; the endpoints documentation lists the envelope and the `429` status.
- Rate limiting adds one Redis round trip per request. Failing open favours availability over strict limits during a Redis outage, when tasks cannot be queued anyway.
- Per-IP limits can throttle many users behind one NAT on sign-in; the limits are configurable for that reason.
- Model spend is still bounded per task by `TASK_TOKEN_BUDGET`; the task-creation limit bounds how many tasks a user can start.
