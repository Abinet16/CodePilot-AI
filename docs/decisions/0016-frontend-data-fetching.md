# ADR 0016: Frontend data fetching, mutations, and form validation

- Status: Accepted
- Date: 2026-12-03

## Context

ADR 0010 settled how the dashboard reads data: pages are server components that call the API with `apiGet` (`apps/web/src/lib/api.ts`, `server-only`) and pass plain props to client components. That keeps first-load JavaScript small, lets pages return real `404`s, and keeps the session cookie out of client code.

The interactive parts were built ad hoc around it:

- Seven client components (`new-task-form`, `plan-review`, `cancel-button`, `open-pr-button`, `repository-toggle`, `checks-form`, `sign-out-button`) each call `fetch` on the `/api` proxy by hand, parse errors their own way, and then call `router.refresh()`. Request and response bodies are typed only by convention.
- Live task status is `AutoRefresh`: a `router.refresh()` every 3 seconds while a task is active, which re-renders the whole server page.
- Forms validate on the server only. The API's Zod pipe answers `400` with a message, and each form shows it differently.

The Day 3 and Day 4 frontend work (toasts, skeletons, form validation, new settings and integrations pages, live status) adds more of the same. The frontend agent spec names TanStack Query and Zod. ADR 0010 §5 kept Zod out of client bundles: `@codepilot/contracts` compiles to CommonJS, which the bundler cannot tree-shake, so one runtime import pulled all of Zod into the browser. This ADR decides how far to adopt each library without undoing that.

## Decision

1. **Reads stay in server components.** Every page keeps fetching its initial data on the server with `apiGet` (ADR 0010). No page moves its first render to the client, and no client component fetches data that the server page could have passed as props.
2. **A typed client for mutations.** `apps/web/src/lib/api-client.ts` (client-safe, no `server-only`) exposes one function per mutation route (`createTask`, `approvePlan`, `requestPlanChanges`, `cancelTask`, `openPullRequest`, `setRepositoryEnabled`, `saveRepositoryChecks`, `signOut`). Request and response types come from `@codepilot/contracts` with `import type` only. Every function returns the same discriminated result, `{ ok: true, data } | { ok: false, error: ApiError }`, where `ApiError` is the envelope from ADR 0019, so every form shows errors the same way.
3. **TanStack Query only for interactive client parts.**
   - Mutations use `useMutation` around the typed client, which gives consistent pending, error, and success states for toasts and disabled buttons. On success they call `router.refresh()` so the server page re-renders with fresh data, as today.
   - Live task status uses `useQuery` with `refetchInterval` against `GET /tasks/:id` while the task is active, and calls `router.refresh()` only when the status or the latest event changes. This replaces the blind 3-second full-page refresh of `AutoRefresh`.
   - The `QueryClientProvider` wraps only the client subtrees that need it. Server data is not hydrated into the query cache: server components remain the source of initial data.
4. **Zod on the client only where it pays for itself, and never through `@codepilot/contracts` runtime imports.**
   - Client forms whose rules are non-trivial (new task, checks configuration, request-changes feedback) validate with Zod before submitting. Simple forms (a single toggle or button) do not.
   - Client code imports `zod/mini` (shipped with zod 4, tree-shakable functional API) directly, not the CommonJS schemas from `@codepilot/contracts`. ADR 0010 §5 stands: client components import types only from contracts.
   - The client schemas duplicate a few limits from the server schemas (for example the 10–4000 character feedback). A unit test imports both and checks that they accept and reject the same sample inputs, so drift fails CI. The server remains the authority; client validation only saves a round trip.
5. **Bundle budget.** Adding TanStack Query and `zod/mini` must be measured, not assumed. The pull request that introduces them records `next build`'s first-load JavaScript for every route before and after. Pages without interactive parts (`/`, `/usage`) must not grow. If a route's first load grows by more than 15 kB gzipped, the change is revisited before merging (for example by loading the form lazily).
6. **No global client state library.** Zustand is not adopted. Server-rendered props plus the query cache cover every current need; a theme preference is a cookie read on the server (so the first paint is right) plus a small client toggle.

## Consequences

- One error shape and one pending/error pattern across all forms, which the toasts and form-validation work on Day 3 builds on.
- Live status costs one small JSON request every few seconds instead of a full server render, and the page re-renders only when something changed.
- Two new runtime dependencies in `apps/web` (`@tanstack/react-query`, `zod`), added by the frontend agent with the bundle measurements above. `@codepilot/contracts` gains no client runtime consumers.
- Client and server validation rules can drift; the parity test catches it, but only for the sample inputs it lists.
- The Playwright fixture API (`apps/web/e2e/fixture-api.mjs`) must answer `GET /tasks/:id` repeatedly with changing statuses to test live updates, and return the ADR 0019 error envelope to test error display.
