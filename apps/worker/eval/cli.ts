import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { arch, platform, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { DockerSandbox } from "@codepilot/sandbox-runner";
import { PrismaClient } from "@prisma/client";
import type { WorkerConfig } from "../src/config";
import { loadConfig } from "../src/config";
import { workerLogger } from "../src/instrumentation";
import { createModels } from "../src/model/factory";
import type { EvalCase } from "./dataset";
import { DEFAULT_DATASET_DIR, loadDataset } from "./dataset";
import { runInSandbox, runWithNode, verifyCase } from "./integrity";
import type { EvalTarget } from "./runner";
import { EvalRunner, settingsFromConfig } from "./runner";
import type { CaseResult, EvalReport } from "./scoring";
import { renderMarkdown, summarize } from "./scoring";

// Stage and model-call logs would bury the progress lines; set LOG_LEVEL to see them.
// The worker logger is created on first use, after this line runs.
process.env.LOG_LEVEL ??= "silent";

const USAGE = `Usage: pnpm eval [options]

Runs the agent benchmark (tests/agent-evals/cases) through the real worker stages.

Options:
  --target <provider:model>  Provider and model to evaluate; repeat for several.
                             Providers: anthropic, gemini, ollama. Example: ollama:qwen2.5-coder:1.5b
                             Default: MODEL_PROVIDER and its model from the environment.
  --case <id>                Run only this case; repeat for several. Default: every case.
  --repeat <n>               Runs per case and target (1-10). Default: 1.
  --out <dir>                Where the JSON and Markdown reports go. Default: docs/evaluation/results
  --keep-rows                Keep the tasks in the database for inspection in the dashboard.
  --verify                   Check dataset integrity instead of running a model.
  --sandbox                  With --verify: run the checks in the Docker sandbox, not local node.
  --help                     Show this help.

Needs the worker's DATABASE_URL, Docker with the sandbox image, and the
provider's key (or a running Ollama). Never needs GitHub.`;

const PROVIDERS = ["anthropic", "gemini", "ollama"] as const;
type Provider = (typeof PROVIDERS)[number];

/** Resolved relative to where `pnpm eval` was typed, not the worker package pnpm runs it in. */
const invokedFrom = process.env.INIT_CWD ?? process.cwd();
const repoRoot = path.resolve(__dirname, "../../..");

const print = (line: string) => process.stderr.write(`${line}\n`);

export function parseTarget(spec: string): { provider: Provider; model: string } {
  const at = spec.indexOf(":");
  const provider = spec.slice(0, at) as Provider;
  const model = spec.slice(at + 1);
  if (at <= 0 || !PROVIDERS.includes(provider) || model.length === 0 || model.length > 100) {
    throw new Error(`Invalid --target ${JSON.stringify(spec)}; expected <provider>:<model> with provider ${PROVIDERS.join(", ")}`);
  }
  return { provider, model };
}

/** The worker configuration for one target: the environment, with the provider and model overridden. */
function configFor(target: { provider: Provider; model: string } | null): WorkerConfig {
  const overrides: Record<string, string> = {};
  if (target) {
    overrides.MODEL_PROVIDER = target.provider;
    if (target.provider === "anthropic") overrides.PLANNING_MODEL = overrides.PATCH_MODEL = target.model;
    if (target.provider === "gemini") overrides.GEMINI_MODEL = target.model;
    if (target.provider === "ollama") overrides.OLLAMA_MODEL = target.model;
  }
  // The harness never touches the queue, so Redis need not be configured.
  return loadConfig({ REDIS_URL: "redis://localhost:6379", ...process.env, ...overrides });
}

function buildTarget(config: WorkerConfig): EvalTarget {
  const models = createModels(config);
  if (!models.planning || !models.patch) throw new Error(`Cannot evaluate ${models.provider}: ${models.missing}`);
  return { provider: models.provider, model: models.planning.model, planning: models.planning, patch: models.patch };
}

/** Loads a local model into memory before the first case, so the first case's latency is not the load time. */
async function warmUp(target: EvalTarget): Promise<void> {
  if (target.provider !== "ollama") return;
  await target.planning.generate({
    system: "Answer with JSON.",
    prompt: 'Return {"ok": true}.',
    schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
    maxOutputTokens: 16,
    signal: AbortSignal.timeout(300_000),
  });
}

function gitCommit(): string {
  try {
    return execFileSync("git", ["-C", repoRoot, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function verify(cases: EvalCase[], sandboxed: boolean, config: WorkerConfig): Promise<number> {
  let run = runWithNode;
  if (sandboxed) {
    const sandbox = new DockerSandbox();
    if (!(await sandbox.ready(config.SANDBOX_IMAGE))) throw new Error(`The sandbox image ${config.SANDBOX_IMAGE} is not available; run pnpm sandbox:build`);
    run = runInSandbox(sandbox, config.SANDBOX_IMAGE, settingsFromConfig(config).sandboxLimits);
  }
  let failed = 0;
  for (const c of cases) {
    const problems = await verifyCase(c, run);
    print(`${problems.length === 0 ? "ok  " : "FAIL"} ${c.id}${problems.map((p) => `\n     - ${p}`).join("")}`);
    if (problems.length > 0) failed++;
  }
  print(`${cases.length - failed}/${cases.length} cases sound (${sandboxed ? "Docker sandbox" : `local node ${process.version}`})`);
  return failed === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      target: { type: "string", multiple: true },
      case: { type: "string", multiple: true },
      repeat: { type: "string", default: "1" },
      out: { type: "string", default: path.join(repoRoot, "docs/evaluation/results") },
      "keep-rows": { type: "boolean", default: false },
      verify: { type: "boolean", default: false },
      sandbox: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });
  if (values.help) {
    print(USAGE);
    return 0;
  }
  const repetitions = Number(values.repeat);
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 10) throw new Error("--repeat must be an integer from 1 to 10");

  const cases = await loadDataset(DEFAULT_DATASET_DIR, values.case);
  if (values.verify) return verify(cases, values.sandbox, configFor(null));

  const targetSpecs = (values.target ?? []).map(parseTarget);
  const configs = targetSpecs.length > 0 ? targetSpecs.map(configFor) : [configFor(null)];
  const targets = configs.map(buildTarget);
  // Repair limits, attempts, and timeouts are not per target: they come from the environment.
  const config = configs[0]!;
  const settings = settingsFromConfig(config);

  const sandbox = new DockerSandbox();
  if (!(await sandbox.ready(settings.sandboxImage))) throw new Error(`The sandbox image ${settings.sandboxImage} is not available; run pnpm sandbox:build`);

  const prisma = new PrismaClient();
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "codepilot-eval-ws-"));
  const runner = new EvalRunner({ prisma, sandbox, settings, workspaceRoot, log: workerLogger(), keepRows: values["keep-rows"] });

  const startedAt = new Date();
  const results: CaseResult[] = [];
  try {
    for (const target of targets) {
      print(`== ${target.provider} / ${target.model}`);
      await warmUp(target);
      for (const c of cases) {
        for (let repetition = 1; repetition <= repetitions; repetition++) {
          const result = await runner.runCase(c, target, repetition);
          results.push(result);
          const label = repetitions > 1 ? `${c.id} #${repetition}` : c.id;
          print(`   ${result.success ? "PASS" : "MISS"} ${label}: ${result.outcome} in ${(result.latencyMs.total / 1000).toFixed(1)}s${result.failureReason ? ` (${result.failureReason.slice(0, 120)})` : ""}`);
        }
      }
    }
  } finally {
    await prisma.$disconnect();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
  const finishedAt = new Date();

  const slug = targets.map((t) => `${t.provider}-${t.model}`).join("_").replace(/[^A-Za-z0-9._-]+/g, "-");
  const runId = `${startedAt.toISOString().slice(0, 10)}-${slug}`;
  const report: EvalReport = {
    schemaVersion: 1,
    runId,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    dataset: { cases: cases.map((c) => c.id), repetitions },
    settings: {
      planningMaxAttempts: settings.planningMaxAttempts,
      patchMaxAttempts: settings.patchMaxAttempts,
      maxRepairs: settings.maxRepairs,
      taskTokenBudget: settings.taskTokenBudget,
      sandboxImage: settings.sandboxImage,
      ...(targets.some((t) => t.provider === "ollama") ? { ollamaContextTokens: config.OLLAMA_CONTEXT_TOKENS } : {}),
      modelTimeoutSeconds: config.MODEL_TIMEOUT_SECONDS,
    },
    environment: { node: process.version, platform: platform(), arch: arch(), commit: gitCommit() },
    summaries: summarize(results),
    results,
  };

  const outDir = path.resolve(invokedFrom, values.out);
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, `${runId}.json`), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(path.join(outDir, `${runId}.md`), renderMarkdown(report));
  const written = path.relative(invokedFrom, path.join(outDir, runId));
  print(`\nWrote ${written.startsWith("..") ? path.join(outDir, runId) : written}.{json,md} in ${((finishedAt.getTime() - startedAt.getTime()) / 1000).toFixed(0)}s`);
  return 0;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      print(err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
