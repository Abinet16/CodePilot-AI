# Agent workflow

The worker drives each task through a fixed pipeline, one stage per status, and stops at two human gates. Every transition is persisted, so a redelivered job resumes where it stopped.

```
QUEUED → ANALYZING → PLANNING → [AWAITING_PLAN_APPROVAL] → GENERATING_PATCH → RUNNING_CHECKS ⇄ REPAIRING
       → [READY_FOR_REVIEW] → OPENING_PR → PR_OPENED          (any active status → FAILED or CANCELLED)
```

This page is an index. The canonical documents:

| Topic | Document |
| --- | --- |
| States, transitions, and the rules they enforce | [architecture/state-machine.md](architecture/state-machine.md) |
| What each stage does, step by step (analysis, planning, patching, checks and repair, PRs), timeouts, retries, cancellation, crashes | [architecture/overview.md](architecture/overview.md) |
| Which code implements each stage | [architecture/modules.md](architecture/modules.md#worker-pipeline-and-stages) |
| Analysis and retrieval | [ADR 0004](decisions/0004-repository-analysis-and-retrieval.md) |
| Planning, orchestration, budgets | [ADR 0005](decisions/0005-structured-planning-and-orchestration.md) |
| Patch generation and git | [ADR 0006](decisions/0006-patch-generation-and-git-workflow.md) |
| Sandboxed checks and bounded repair | [ADR 0007](decisions/0007-sandboxed-checks-and-bounded-repair.md) |
| Pull requests | [ADR 0008](decisions/0008-pull-request-integration.md) |
| Model providers (Anthropic, Gemini, Ollama) | [ADR 0009](decisions/0009-pluggable-model-providers.md) |
| Read-only tool calling (planned) | [ADR 0017](decisions/0017-bounded-read-only-tool-calling.md) |
| How well it works: benchmark, metrics, results | [evaluation/README.md](evaluation/README.md) |

## Invariants

- The model never chooses a command; checks are maintainer-configured profiles.
- Every path the model proposes is policy-checked, and patches touch only files in the approved plan.
- All untrusted text reaches the model fenced with a per-request nonce; every answer is schema-validated.
- Nothing is written before a plan is approved, and nothing leaves the worker before a reviewer requests a PR. PRs are always drafts; the agent never merges.
- Attempts, repairs, plan versions, stage time, and tokens are all bounded.
