import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import type { TaskStatus } from "@codepilot/contracts";
import type { PatchLimits } from "@codepilot/agent-core";
import { DEFAULT_PATCH_LIMITS } from "@codepilot/agent-core";
import type { GitHubRepository, InstallationGitHub } from "@codepilot/github";
import type { Logger } from "@codepilot/observability";
import type { SandboxLimits } from "@codepilot/sandbox-runner";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createAnalyzeStage } from "../src/analysis/analyze-stage";
import { ContextRetriever } from "../src/analysis/retriever";
import { SnapshotStore } from "../src/analysis/snapshot-store";
import { WorkspaceManager } from "../src/analysis/workspace";
import type { SandboxRunner } from "../src/checks/checks-stage";
import { createChecksStage } from "../src/checks/checks-stage";
import type { WorkerConfig } from "../src/config";
import { instrumentStages, traceModel, traceSandbox } from "../src/instrumentation";
import type { StructuredModel } from "../src/model/structured-model";
import { createPatchStage } from "../src/patching/patch-stage";
import { createRepairStage } from "../src/patching/repair-stage";
import type { StageHandler } from "../src/pipeline";
import { runPipeline } from "../src/pipeline";
import { createPlanStage } from "../src/planning/plan-stage";
import { RunRecorder } from "../src/runs";
import { TaskStateStore } from "../src/task-state";
import { createFixtureRepo } from "../test/git-fixture";
import type { EvalCase } from "./dataset";
import { fixtureFiles, referenceCheck } from "./dataset";
import type { CaseResult, EvalTargetId, TaskFacts } from "./scoring";
import { scoreCase } from "./scoring";

/** A provider/model under evaluation. Planning and patching may use different models, as in the worker. */
export interface EvalTarget extends EvalTargetId {
  planning: StructuredModel;
  patch: StructuredModel;
}

/** The worker settings a run uses. Taken from the same environment variables as the worker. */
export interface EvalSettings {
  planningMaxAttempts: number;
  planningMaxOutputTokens: number;
  patchMaxAttempts: number;
  patchMaxOutputTokens: number;
  maxRepairs: number;
  taskTokenBudget: number;
  gitTimeoutMs: number;
  stageTimeoutsMs: Partial<Record<TaskStatus, number>>;
  sandboxImage: string;
  sandboxLimits: SandboxLimits;
  checkOutputBytes: number;
  checkOutputChars: number;
  patchLimits: PatchLimits;
}

export function settingsFromConfig(config: WorkerConfig): EvalSettings {
  return {
    planningMaxAttempts: config.PLANNING_MAX_ATTEMPTS,
    planningMaxOutputTokens: config.PLANNING_MAX_OUTPUT_TOKENS,
    patchMaxAttempts: config.PATCH_MAX_ATTEMPTS,
    patchMaxOutputTokens: config.PATCH_MAX_OUTPUT_TOKENS,
    maxRepairs: config.MAX_REPAIR_ATTEMPTS,
    taskTokenBudget: config.TASK_TOKEN_BUDGET,
    gitTimeoutMs: config.GIT_TIMEOUT_SECONDS * 1000,
    stageTimeoutsMs: {
      ANALYZING: config.ANALYZE_TIMEOUT_SECONDS * 1000,
      PLANNING: config.PLAN_TIMEOUT_SECONDS * 1000,
      GENERATING_PATCH: config.PATCH_TIMEOUT_SECONDS * 1000,
      RUNNING_CHECKS: config.CHECKS_TIMEOUT_SECONDS * 1000,
      REPAIRING: config.REPAIR_TIMEOUT_SECONDS * 1000,
    },
    sandboxImage: config.SANDBOX_IMAGE,
    sandboxLimits: { memoryMb: config.SANDBOX_MEMORY_MB, cpus: config.SANDBOX_CPUS, pids: config.SANDBOX_PIDS, tmpfsMb: config.SANDBOX_TMPFS_MB },
    checkOutputBytes: config.CHECK_OUTPUT_KB * 1024,
    checkOutputChars: config.CHECK_OUTPUT_CHARS,
    patchLimits: { ...DEFAULT_PATCH_LIMITS, maxFileBytes: config.PATCH_MAX_FILE_KB * 1024, maxChangedLines: config.PATCH_MAX_CHANGED_LINES },
  };
}

export interface EvalRunnerDeps {
  prisma: PrismaClient;
  sandbox: SandboxRunner;
  settings: EvalSettings;
  /** Workspaces are created here and removed by the stages; the caller removes the root. */
  workspaceRoot: string;
  log: Logger;
  /** Keep the task's database rows after scoring, for inspection in the dashboard. */
  keepRows?: boolean;
}

/** Owner of every repository the harness creates, so its rows are easy to recognize. */
export const EVAL_OWNER = "codepilot-eval";

/** GitHub ids far above anything real or used by the test suites, random per run so concurrent runs never collide. */
function freshGithubId(): bigint {
  return 7_000_000_000_000_000_000n + BigInt(`0x${randomBytes(7).toString("hex")}`);
}

/**
 * Runs each case through the real worker stages, ANALYZING to READY_FOR_REVIEW
 * or FAILED, against a local fixture repository and a fake GitHub:
 * - the fixture is a git repository fetched over file://, as the integration tests do;
 * - the plan is auto-approved (requirePlanApproval false), the human gate the benchmark skips;
 * - checks run the case's hidden check in the real Docker sandbox;
 * - every row (user, installation, repository, task) is fresh, and removed after scoring.
 */
export class EvalRunner {
  private readonly states: TaskStateStore;
  private readonly workspaces: WorkspaceManager;

  constructor(private readonly deps: EvalRunnerDeps) {
    this.states = new TaskStateStore(deps.prisma);
    this.workspaces = new WorkspaceManager(deps.workspaceRoot);
  }

  async runCase(c: EvalCase, target: EvalTarget, repetition = 1): Promise<CaseResult> {
    const { prisma } = this.deps;
    const fixture = createFixtureRepo(fixtureFiles(c));
    const userId = (await prisma.user.create({ data: { githubId: freshGithubId(), githubLogin: `${EVAL_OWNER}-${randomBytes(4).toString("hex")}` } })).id;
    const installation = await prisma.githubInstallation.create({ data: { installationId: freshGithubId(), accountLogin: EVAL_OWNER } });
    try {
      const repository = await prisma.repository.create({
        data: {
          installationId: installation.id,
          githubRepoId: freshGithubId(),
          owner: EVAL_OWNER,
          name: `${c.id}-${randomBytes(4).toString("hex")}`,
          defaultBranch: "main",
          enabled: true,
        },
      });
      await prisma.repositorySettings.create({
        data: { repositoryId: repository.id, checks: [referenceCheck(c)] as unknown as Prisma.InputJsonArray },
      });
      const issue = await prisma.issue.create({ data: { repositoryId: repository.id, githubIssueNumber: c.issueNumber, title: c.title, body: c.body } });
      const task = await prisma.agentTask.create({
        data: { repositoryId: repository.id, issueId: issue.id, requestedById: userId, requirePlanApproval: false },
      });

      const github: InstallationGitHub = {
        getInstallationToken: async () => "unused-for-file-remotes",
        getRepository: async (_id, owner, name) =>
          ({ id: 1, name, owner: { login: owner }, default_branch: "main", private: true, archived: false, size: 1 }) as GitHubRepository,
        getBranchHeadSha: async () => fixture.commitSha,
      };

      const stageMs: Record<string, number> = {};
      const stages = this.timed(this.stages(target, github, fixture.url), stageMs);
      const started = performance.now();
      await runPipeline(
        task.id,
        {
          stages,
          stageTimeoutsMs: this.deps.settings.stageTimeoutsMs,
          loadStatus: async (id) => (await prisma.agentTask.findUniqueOrThrow({ where: { id } })).status as TaskStatus,
          transition: (id, from, to) => this.states.transition(id, from, to),
          fail: (id, from, reason) => this.states.fail(id, from, reason),
        },
        new AbortController().signal,
      );
      const total = Math.round(performance.now() - started);

      return scoreCase(c, { provider: target.provider, model: target.model }, repetition, await this.facts(task.id), { total, stages: stageMs });
    } finally {
      if (!this.deps.keepRows) {
        // Tasks reference their requester without cascading, so the installation (repository, tasks) goes first.
        await prisma.githubInstallation.delete({ where: { id: installation.id } });
        await prisma.user.delete({ where: { id: userId } });
      }
      await rm(fixture.dir, { recursive: true, force: true });
    }
  }

  private stages(target: EvalTarget, github: InstallationGitHub, remote: string): Partial<Record<TaskStatus, StageHandler>> {
    const { prisma, settings, log } = this.deps;
    const runs = new RunRecorder(prisma, target.provider);
    const remoteUrl = () => remote;
    const patchDeps = {
      prisma,
      model: traceModel(target.patch, target.provider, log),
      runs,
      workspaces: this.workspaces,
      github,
      remoteUrl,
      maxAttempts: settings.patchMaxAttempts,
      taskTokenBudget: settings.taskTokenBudget,
      maxOutputTokens: settings.patchMaxOutputTokens,
      gitTimeoutMs: settings.gitTimeoutMs,
      limits: settings.patchLimits,
      author: { name: "CodePilot Eval", email: "eval@codepilot.invalid" },
    };
    return instrumentStages(
      {
        QUEUED: async () => "ANALYZING",
        ANALYZING: createAnalyzeStage({
          prisma,
          github,
          snapshots: new SnapshotStore(prisma),
          retriever: new ContextRetriever(prisma),
          workspaces: this.workspaces,
          maxRepositorySizeMb: 100,
          gitTimeoutMs: settings.gitTimeoutMs,
          snapshotsToKeep: 1,
          remoteUrl,
        }),
        PLANNING: createPlanStage({
          prisma,
          model: traceModel(target.planning, target.provider, log),
          runs,
          maxAttempts: settings.planningMaxAttempts,
          taskTokenBudget: settings.taskTokenBudget,
          maxOutputTokens: settings.planningMaxOutputTokens,
        }),
        GENERATING_PATCH: createPatchStage(patchDeps),
        RUNNING_CHECKS: createChecksStage({
          prisma,
          sandbox: traceSandbox(this.deps.sandbox, log),
          workspaces: this.workspaces,
          github,
          remoteUrl,
          gitTimeoutMs: settings.gitTimeoutMs,
          image: settings.sandboxImage,
          limits: settings.sandboxLimits,
          maxOutputBytes: settings.checkOutputBytes,
          outputChars: settings.checkOutputChars,
          maxRepairs: settings.maxRepairs,
        }),
        REPAIRING: createRepairStage({ ...patchDeps, maxRepairs: settings.maxRepairs }),
      },
      log,
    );
  }

  /** Adds each stage's wall-clock time to `into`; a stage that runs twice (checks after a repair) accumulates. */
  private timed(stages: Partial<Record<TaskStatus, StageHandler>>, into: Record<string, number>): Partial<Record<TaskStatus, StageHandler>> {
    const wrapped: Partial<Record<TaskStatus, StageHandler>> = {};
    for (const [status, handler] of Object.entries(stages) as Array<[TaskStatus, StageHandler]>) {
      if (status === "QUEUED") {
        wrapped[status] = handler;
        continue;
      }
      wrapped[status] = async (ctx) => {
        const started = performance.now();
        try {
          return await handler(ctx);
        } finally {
          into[status] = (into[status] ?? 0) + Math.round(performance.now() - started);
        }
      };
    }
    return wrapped;
  }

  private async facts(taskId: string): Promise<TaskFacts> {
    const { prisma } = this.deps;
    const task = await prisma.agentTask.findUniqueOrThrow({
      where: { id: taskId },
      include: {
        plans: { select: { id: true } },
        runs: { orderBy: { attemptNumber: "asc" }, select: { stage: true, status: true } },
        patches: { orderBy: { version: "asc" }, select: { status: true, files: true, patchContent: true } },
        testRuns: { select: { id: true } },
        events: { where: { toStatus: "FAILED" }, select: { fromStatus: true } },
      },
    });
    const usage = await prisma.usageRecord.aggregate({ where: { taskId }, _sum: { inputTokens: true, outputTokens: true, estimatedCost: true } });
    return {
      finalStatus: task.status,
      failedFrom: task.events[0]?.fromStatus ?? null,
      failureReason: task.failureReason,
      plans: task.plans.length,
      modelCalls: task.runs.map((r) => ({ stage: r.stage, status: r.status })),
      patches: task.patches.map((p) => ({
        status: p.status,
        files: (p.files as Array<{ path: string; change: string }>).map((f) => ({ path: f.path, change: f.change })),
        diff: p.patchContent,
      })),
      checkRuns: task.testRuns.length,
      inputTokens: usage._sum.inputTokens ?? 0,
      outputTokens: usage._sum.outputTokens ?? 0,
      costUsd: Number(usage._sum.estimatedCost ?? 0),
    };
  }
}
