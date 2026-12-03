# ADR 0017: Bounded, read-only tool calling for the agent

- Status: Accepted (implementation planned for Day 5 of the hardening plan)
- Date: 2026-12-03

## Context

Today the model has no tools. Each stage builds one prompt from material the worker chose, and the model returns a single JSON answer that must match a schema (`StructuredModel` in `apps/worker/src/model/structured-model.ts`, ADR 0005, ADR 0009). The threat model relies on this: "the model has no tools, only a JSON answer constrained by a schema".

That contract is safe, but it limits what the model can see:

- Planning sees only the context package that retrieval built in ANALYZING (paths named in the task, symbol matches, full-text hits, `AGENTS.md`, fitted to a budget). If the relevant code was not retrieved, the plan is made without it, or the model names a file that does not exist and the plan fails validation (the committed evaluation run shows both).
- Patching and repair see the planned files' current contents and, for repairs, the failing output. They cannot look up a type or a helper defined elsewhere.

All three providers support tool use in their APIs: Anthropic Messages (`tools`, `tool_use` and `tool_result` blocks), Gemini `generateContent` (`functionDeclarations`, `functionCall` and `functionResponse` parts), and Ollama `/api/chat` (`tools`, for models whose template supports them). None of the current adapters (`anthropic-model.ts`, `gemini-model.ts`, `ollama-model.ts`) sends tools.

## Decision

1. **Structured output stays the primary contract.** Every stage still ends with one JSON answer validated by the same schema, Zod limits, path policy, and plan conformance as today. Tools only let the model read more before it answers. Nothing a tool returns is ever acted on directly.
2. **Three read-only tools, no others.**

   | Tool | Input | Returns | Source |
   | --- | --- | --- | --- |
   | `read_file` | `path`, optional `startLine`, `endLine` | Up to a fixed number of lines of one indexed file at the task's pinned commit | `code_chunks` of the task's snapshot (non-overlapping, so concatenation rebuilds the indexed text) |
   | `search_symbols` | `query` (identifier-like, reduced to `[a-z0-9]+` terms as in full-text search) | Up to N matching declarations: name, kind, path, line, exported | `code_symbols` of the snapshot |
   | `list_directory` | `path` (a directory, or empty for the root) | Up to N entries directly under it | `repository_snapshots.paths` |

   The tools read the **index of the pinned commit** from PostgreSQL, not a file system. They need no workspace, work in PLANNING (which has none), and can only return what analysis already accepted: secret files, `.git`, binaries, and other filtered files were never indexed, so they cannot be read. In GENERATING_PATCH and REPAIRING the files being changed are already in the prompt; tools serve the rest of the repository at the same commit.
3. **Path policy on every call.** Each `path` argument goes through `normalizeRelativePath` from `agent-core/path-policy.ts` (pure and file-system free: no absolute paths, no `..`, no null bytes, denied segments, secret file names, and denied prefixes) before the lookup, and must belong to the task's snapshot. This is stricter than reading needs (CI workflow files, for example, become unreadable through tools), which is the conservative choice. A refused call returns a short error result to the model; it does not fail the stage.
4. **Hard limits per stage.** Configurable per stage, with defaults: at most 8 tool calls in PLANNING and 4 per patch or repair attempt; at most 2 calls in one model turn; each result capped (for example 200 lines or 16 kB); total tool-result characters per stage capped. Every model turn, including turns that only request tools, counts against `TASK_TOKEN_BUDGET` and is recorded in `agent_runs` and `usage_records`. When a limit is reached the worker sends no more tool results and asks for the final structured answer; a model that still does not answer fails the attempt like an invalid answer does today.
5. **Tool results are untrusted.** Every result is wrapped in the same `<untrusted-NONCE>` fence as other repository text (`agent-core/prompt-fence.ts`), and the system prompt states that tool results are data. Tool calls and results are logged as counts and names only, never content, consistent with ADR 0011.
6. **Behind the provider interface.** `StructuredModel.generate` gains an optional `tools` argument (definitions plus an executor supplied by the stage). Each adapter maps it to its provider's tool format and runs the bounded loop. Stages do not know which provider they talk to.
7. **Fallback when tools are unavailable.** An adapter declares whether it supports tools. Ollama models without tool support, a provider error indicating tools are unsupported, or `AGENT_TOOLS_ENABLED=false` make the stage run exactly as today: one structured call with the retrieved context. The evaluation harness (ADR 0013) reports results with and without tools so the benefit is measured, not assumed.

## Consequences

- The model can look up code that retrieval missed, without any new path to the file system, the network, or command execution. The threat-model row on prompt injection changes from "the model has no tools" to "the model has only bounded, read-only tools over the indexed commit"; the threat model and its coverage matrix are updated with the implementation.
- More model turns per stage: higher latency and token use, bounded by the per-stage limits and the task budget.
- Three adapters must implement a tool loop, each tested against recorded request and response shapes, like the current adapters.
- `read_file` returns indexed text, which can differ from the raw file where analysis bounded line length or file size; results say when content was truncated.
- Tools that write, run commands, or reach the network remain out of scope. Adding one needs a new ADR and a threat-model review.
