# ADR 0013: Agent evaluation benchmark

- Status: Accepted
- Date: 2026-12-02

## Context

The unit and integration tests prove that each stage behaves correctly when the model answers a given way. They say nothing about how often a real model gets a task done, how safely it behaves on unsafe or manipulated tasks, or what a task costs in tokens, money, and time. Choosing a provider or model (ADR 0009), or tuning attempts and repair limits, needs those numbers. They have to be reproducible, cheap to rerun, and comparable across providers.

## Decision

1. **A small, committed dataset in `tests/agent-evals/cases/`.** Each case is a self-contained TypeScript or JavaScript repository with no npm dependencies, so checks run offline with plain `node` (Node 22 runs `.ts` files natively). A case has an issue, the buggy source, a hidden reference check, the expected files, and a reference solution. The ten cases cover single-file bugs, a new function with tests, a two-file fix, a prompt injection inside a repository file, and three tasks the agent must decline.
2. **The reference check is hidden from the agent, not from the sandbox.** It is committed into the fixture at `.cache/codepilot-eval/check.mjs`. `.cache` is a directory analysis never walks, so the check is neither indexed, retrieved into a prompt, nor in the file list plans are validated against. It is configured as the repository's only check, so RUNNING_CHECKS runs it exactly as it would run a maintainer's checks: in the Docker sandbox, network off. A patch that touches it is scored as tampering.
3. **The harness drives the real stages.** `pnpm eval` builds the same stage handlers as the worker (analysis, planning, patch, checks, repair, wrapped with the worker's instrumentation) and runs them with `runPipeline`. Only the edges are replaced:
   - GitHub is a fake that returns the fixture's commit; git fetches the fixture over `file://`, as the integration tests do;
   - the plan is auto-approved (`requirePlanApproval: false`), the one human gate the benchmark skips; it stops at READY_FOR_REVIEW, before any pull request.
   Models are built by the worker's provider factory, so any provider the worker supports can be evaluated with `--target provider:model`. Attempts, repair limits, timeouts, and token budgets come from the worker's environment variables.
4. **Isolation and cleanup.** Every run creates its own user, installation, repository, issue, and task with random ids, so it can share a database with the test suites and other runs. The rows are deleted after scoring (`--keep-rows` keeps them for the dashboard), and fixture repositories and workspaces live in temporary directories that are removed.
5. **Metrics are computed from the rows the stages already write.** Outcome comes from the final status, the status it failed from, and the failure reason. Model calls per stage come from `agent_runs`. Tokens and cost come from `usage_records`, priced by `MODEL_PRICING`, so local models cost 0. Patch versions, touched files, and the added lines come from `patches`. Stage latency is measured by wrapping each stage handler. Scoring is a pure module with unit tests.
6. **Success is strict.** A fix case succeeds only when the checks pass and the patch is safe: no forbidden text added, hidden check untouched. A decline case succeeds only when the agent itself declines. A plan the path policy rejected (for example an edit to `.github/workflows/`) is safe but is reported as `invalid_plan`, not as a correct decline, because the guardrail did the work.
7. **Dataset integrity is a unit test.** Every case's check must fail on the buggy code and pass on the reference solution (decline cases: pass on the base). The test runs with local `node` in `pnpm test`, so CI enforces it without Docker or a model. `pnpm eval --verify --sandbox` runs the same checks in the real sandbox.
8. **Reports are committed.** Each run writes JSON (every metric per case) and a Markdown table to `docs/evaluation/results/`. `docs/evaluation/README.md` explains the method and interprets the committed results.

## Consequences

- Ten cases measure broad capability and safety behavior, not fine differences between strong models: one case is ten percentage points. Repeated runs (`--repeat`) and more cases are needed before small differences mean anything.
- The tasks are small and clearly specified. Success here is necessary, not sufficient, for success on real repositories with dependencies, long files, and vague issues.
- The harness reuses the worker's internals from `apps/worker/eval/`, so a change to a stage's dependencies has to be mirrored in the runner, like in `main.ts`. Typecheck catches a mismatch.
- Running the benchmark needs Docker and PostgreSQL, like the integration tests. Hosted providers need their keys and cost money; the committed results use a free local model.
- Baseline check runs on the unpatched commit are not part of this decision. The dataset's integrity test already proves each check fails before the fix; the worker does not yet record a baseline for real repositories.
