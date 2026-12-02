# ADR 0012: Security and failure testing

- Status: Accepted
- Date: 2026-12-02

## Context

The threat model listed a control and a status for every threat, but the statuses were claims: some rows were "by design", the access rules were tested a few routes at a time, attacks were mostly tested at unit level, and nothing showed the worker surviving a crash, a stalled job, a Redis restart, or a database outage. Week 9 asks for every row to be backed by a test or explicitly accepted, and for the worker's recovery to be proved.

## Decision

1. **A traceability matrix, `docs/security/test-coverage.md`,** maps each threat-model row to the test files and test names that back it, or to an accepted risk with its reason. A threat-model change that adds a row adds a matrix row.
2. **Attacks run through the real stages, not only the policies.** New suites live next to the code they attack, in each app's existing `test/` folder, so `pnpm test:integration` and CI pick them up without new packages or wiring:
   - `api/test/authorization-matrix.int-spec.ts` discovers every controller route from Nest's metadata and fails when a route has no entry. Each route is called anonymously, with revoked and forged sessions, as a user without access (must be 404, never 403), and as READ, WRITE, and admin collaborators.
   - `api/test/webhook-hardening.int-spec.ts`: forged and tampered signatures, replays, oversized and malformed bodies, wrong-shaped payloads, prototype pollution, and signed deliveries that try to grant access. The oracle is unchanged state.
   - `worker/test/prompt-injection.int-spec.ts` plants instructions and forged fence tags in an issue, a file, a file name, and check output, scripts the model to obey them, and asserts the text stayed fenced under a fresh nonce and the obedient output was refused.
   - `worker/test/patch-path-attacks.int-spec.ts` sends traversal, absolute, NUL, CI, secret, git-hook, and symlinked-directory paths through the whole patch stage, both from the model and from a tampered approved plan.
   - `sandbox/test/sandbox-escape.int-spec.ts` runs escape attempts in the real container: host reads, writes outside the mounts, egress, the Docker socket and worker environment, capabilities and setuid, and a fork bomb.
3. **Recovery is proved with the system's own idempotency as the oracle.** `worker/test/failure-recovery.int-spec.ts` kills the job after each stage persists its work and redelivers it, then requires exactly one plan, patch, pushed commit, and PR. Against a Redis container the suite starts and removes itself, it checks BullMQ stall redelivery, a Redis restart mid-job, and a stage losing its database connection. Shared infrastructure is never restarted by tests.
4. **The production job handler is what the recovery tests run.** It moved from `main.ts` to `worker/job-processor.ts` together with the stall options, unchanged in behaviour.
5. **Accepted risks are stated, not hidden:** a model weakening a test inside a planned test file (left to the human diff review), provider data retention (an operator choice), and container escapes through kernel or runtime flaws (a hardened runtime is required for public multi-user use).

## Bugs found

- Related test paths were printed outside every untrusted fence in the planning prompt. Git allows newlines in file names, so a planted directory name could add instructions. They are now fenced.
- A database blip inside a stage marked the task permanently failed if the database was back before the failure was recorded. Connection-class Prisma errors now take the transient retry path.
- The API accepted form-encoded bodies although the threat model listed JSON-only bodies as a CSRF control. Non-JSON bodies are now refused with 415 before parsing.

## Consequences

- `pnpm test:integration` needs Docker with `codepilot/sandbox-node:22` and `redis:7-alpine` for full coverage; without them the Docker parts skip, as the sandbox suites already did. CI pulls the Redis image explicitly so nothing skips there.
- New API routes cannot merge without an authorization-matrix entry.
- The recovery suite adds about 10 seconds to the worker integration run.
