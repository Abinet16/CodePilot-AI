import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ContextPackage, RunTaskJob } from "@codepilot/contracts";
import { JOBS, QUEUES, TaskStatus, taskJobId } from "@codepilot/contracts";
import { DEFAULT_PATCH_LIMITS } from "@codepilot/agent-core";
import type { Prisma } from "@prisma/client";
import { PrismaClient } from "@prisma/client";
import type { Job, WorkerOptions } from "bullmq";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { WorkspaceManager } from "../src/analysis/workspace";
import { workerLogger } from "../src/instrumentation";
import type { TaskJobResult } from "../src/job-processor";
import { TASK_WORKER_OPTIONS, createTaskProcessor } from "../src/job-processor";
import type { StructuredModel } from "../src/model/structured-model";
import type { StageContext, StageHandler } from "../src/pipeline";
import { createPatchStage } from "../src/patching/patch-stage";
import { createPlanStage } from "../src/planning/plan-stage";
import { createOpenPullRequestStage } from "../src/pull-requests/open-pr-stage";
import { RunRecorder } from "../src/runs";
import { TaskStateStore } from "../src/task-state";
import { FakePullRequestGitHub } from "./fake-pr-github";
import { createFixtureRepo } from "./git-fixture";
import { ScriptedModel, answer } from "./scripted-model";

const REDIS_IMAGE = "redis:7-alpine";

function redisImagePresent(): boolean {
  try {
    execFileSync("docker", ["image", "inspect", REDIS_IMAGE], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function until<T>(check: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 45_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // Not ready yet (for example, Redis is restarting).
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** A disposable Redis this suite owns, so it can be restarted without touching shared infrastructure. */
class RedisContainer {
  readonly name = `codepilot-recovery-redis-${process.pid}-${Date.now()}`;
  port = 0;

  get url(): string {
    return `redis://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.port = await freePort();
    // Append-only so queued and active jobs survive a restart, as a production Redis should be configured.
    execFileSync("docker", ["run", "-d", "--name", this.name, "-p", `127.0.0.1:${this.port}:6379`, REDIS_IMAGE, "redis-server", "--appendonly", "yes"], { stdio: "ignore" });
    await this.ready();
  }

  async restart(): Promise<void> {
    execFileSync("docker", ["restart", "--time", "5", this.name], { stdio: "ignore", timeout: 60_000 });
    await this.ready();
  }

  remove(): void {
    execFileSync("docker", ["rm", "--force", this.name], { stdio: "ignore" });
  }

  private async ready(): Promise<void> {
    await until(async () => {
      const probe = new Redis(this.url, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
      try {
        await probe.connect();
        return (await probe.ping()) === "PONG";
      } finally {
        probe.disconnect();
      }
    }, "Redis to accept connections");
  }
}

const fixture = createFixtureRepo({
  "package.json": '{ "name": "shop" }\n',
  "src/pagination.js": "module.exports = (total, size) => Math.floor(total / size);\n",
});

const analysis: ContextPackage = {
  repository: "acme/shop",
  branch: "main",
  commitSha: fixture.commitSha,
  query: "Fix pages",
  profile: {
    languages: { javascript: 1 },
    primaryLanguage: "javascript",
    supported: true,
    packageManager: "npm",
    typescript: false,
    frameworks: [],
    testFrameworks: [],
    scripts: {},
    monorepo: false,
    instructionFiles: [],
    testFileCount: 0,
    directories: { src: 1 },
  },
  stats: { indexedFiles: 2, indexedBytes: 100, skipped: {}, truncated: false },
  snippets: [{ path: "src/pagination.js", startLine: 1, endLine: 1, content: "module.exports = (total, size) => Math.floor(total / size);", score: 10, reasons: ["path_mentioned"] }],
  relatedTests: [],
  budget: { maxChars: 48_000, usedChars: 60, droppedSnippets: 0 },
};

const planAnswer = answer({
  kind: "plan",
  reason: null,
  plan: {
    summary: "Count the last partial page",
    assumptions: [],
    affectedFiles: [{ path: "src/pagination.js", change: "modify", reason: "Holds the bug" }],
    implementationSteps: ["Round up"],
    testPlan: ["node test.js"],
    risks: [],
  },
});

const patchAnswer = answer({
  kind: "patch",
  reason: null,
  patch: {
    summary: "Use Math.ceil so the last partial page counts",
    commitMessage: "Count the last partial page",
    files: [{ path: "src/pagination.js", change: "modify", edits: [{ find: "Math.floor", replace: "Math.ceil" }], content: null }],
  },
});

/** Never settles: the worker process "died" here. The pipeline's stage race lets it go once the job is aborted. */
const dieHere = () => new Promise<never>(() => undefined);

const remoteBranches = () =>
  execFileSync("git", ["-C", fixture.dir, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/codepilot/"]).toString().trim().split("\n").filter(Boolean);

/**
 * Worker failure and recovery. The oracle is the system's own idempotency:
 * however a job dies or is redelivered, a task ends with one plan, one patch,
 * one pushed commit, and one pull request, and never in a corrupt status.
 */
describe("worker failure and recovery (PostgreSQL, git, BullMQ)", () => {
  const prisma = new PrismaClient();
  const states = new TaskStateStore(prisma);
  const runs = new RunRecorder(prisma);
  const root = mkdtempSync(path.join(tmpdir(), "codepilot-recovery-ws-"));
  const workspaces = new WorkspaceManager(root);
  const author = { name: "CodePilot AI", email: "codepilot@codepilot.invalid" };
  const log = workerLogger();
  const suffix = Date.now() * 1000 + 480;
  const owned: string[] = [];
  let seq = 0;
  let userId: string;
  let installationId: string;

  async function createTask() {
    const n = ++seq;
    const repository = await prisma.repository.create({
      data: { installationId, githubRepoId: BigInt(suffix + n), owner: "acme", name: `recovery-${suffix}-${n}`, defaultBranch: "main", enabled: true },
    });
    await prisma.repositorySnapshot.create({
      data: {
        repositoryId: repository.id,
        commitSha: fixture.commitSha,
        profile: analysis.profile as unknown as Prisma.InputJsonObject,
        stats: analysis.stats as unknown as Prisma.InputJsonObject,
        paths: ["package.json", "src/pagination.js"],
      },
    });
    const task = await prisma.agentTask.create({
      data: {
        repositoryId: repository.id,
        requestedById: userId,
        description: `Fix pages: the last partial page is dropped (${n})`,
        status: "PLANNING",
        baseSha: fixture.commitSha,
        analysis: analysis as unknown as Prisma.InputJsonObject,
      },
    });
    owned.push(task.id);
    return task.id;
  }

  /** Stands in for the sandbox: records a passing verification of the latest patch. */
  const passingChecks: StageHandler = async ({ taskId }) => {
    const patch = await prisma.patch.findFirstOrThrow({ where: { taskId }, orderBy: { version: "desc" } });
    if (patch.status !== "VERIFIED") {
      await prisma.testRun.create({
        data: {
          taskId,
          patchId: patch.id,
          runnerImage: "codepilot/sandbox-node:22",
          status: "PASSED",
          startedAt: new Date(),
          completedAt: new Date(),
          results: { create: [{ position: 0, profileId: "test", kind: "test", command: "node test.js", status: "PASSED", exitCode: 0, outputSummary: "ok", durationMs: 5 }] },
        },
      });
      await prisma.patch.update({ where: { id: patch.id }, data: { status: "VERIFIED" } });
    }
    return TaskStatus.READY_FOR_REVIEW;
  };

  function stages(model: StructuredModel, github: FakePullRequestGitHub, db: PrismaClient = prisma): Partial<Record<TaskStatus, StageHandler>> {
    return {
      [TaskStatus.PLANNING]: createPlanStage({ prisma: db, model, runs: new RunRecorder(db), maxAttempts: 1, taskTokenBudget: 500_000, maxOutputTokens: 16_000 }),
      [TaskStatus.GENERATING_PATCH]: createPatchStage({
        prisma,
        model,
        runs,
        workspaces,
        github: null,
        maxAttempts: 1,
        taskTokenBudget: 500_000,
        maxOutputTokens: 32_000,
        gitTimeoutMs: 30_000,
        limits: DEFAULT_PATCH_LIMITS,
        author,
        remoteUrl: () => fixture.url,
      }),
      [TaskStatus.RUNNING_CHECKS]: passingChecks,
      [TaskStatus.OPENING_PR]: createOpenPullRequestStage({ prisma, github, workspaces, gitTimeoutMs: 30_000, author, remoteUrl: () => fixture.url }),
    };
  }

  /** Runs the real stage, then dies before the pipeline can record the transition. */
  const crashAfter = (stage: StageHandler): StageHandler => async (ctx: StageContext) => {
    await stage(ctx);
    return dieHere();
  };

  function processor(stageMap: Partial<Record<TaskStatus, StageHandler>>) {
    const timeouts = Object.fromEntries(Object.keys(stageMap).map((s) => [s, 120_000]));
    return createTaskProcessor({ prisma, stages: stageMap, stageTimeoutsMs: timeouts, cancellationPollMs: 100, log });
  }

  /** The job BullMQ would deliver for this task and resume reason. */
  const delivery = (taskId: string, key: Parameters<typeof taskJobId>[1]) =>
    ({ id: taskJobId(taskId, key), name: JOBS.RUN_TASK, data: { taskId }, attemptsMade: 0, opts: { attempts: 3 } }) as unknown as Job<RunTaskJob>;

  const status = async (taskId: string) => (await prisma.agentTask.findUniqueOrThrow({ where: { id: taskId } })).status;

  async function counts(taskId: string) {
    const [plans, patches, pullRequests, failures] = await Promise.all([
      prisma.implementationPlan.count({ where: { taskId } }),
      prisma.patch.count({ where: { taskId } }),
      prisma.pullRequest.count({ where: { taskId } }),
      prisma.taskEvent.count({ where: { taskId, toStatus: "FAILED" } }),
    ]);
    return { plans, patches, pullRequests, failures };
  }

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { githubId: BigInt(suffix), githubLogin: `recovery-${suffix}` } })).id;
    installationId = (await prisma.githubInstallation.create({ data: { installationId: BigInt(suffix), accountLogin: "acme" } })).id;
  });

  afterAll(async () => {
    // Release handlers left hanging by simulated crashes: a terminal task aborts their jobs.
    await prisma.agentTask.updateMany({ where: { id: { in: owned }, status: { notIn: ["PR_OPENED", "FAILED", "CANCELLED"] } }, data: { status: "CANCELLED" } });
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
    rmSync(root, { recursive: true, force: true });
    rmSync(fixture.dir, { recursive: true, force: true });
  });

  it("resumes after a crash in every stage without duplicating plans, patches, commits, or PRs", async () => {
    const taskId = await createTask();
    const github = new FakePullRequestGitHub(fixture.dir);
    const model = new ScriptedModel([planAnswer, patchAnswer]);
    const normal = stages(model, github);

    // Planning: the plan is stored, then the worker dies before PLANNING -> AWAITING_PLAN_APPROVAL.
    void processor({ ...normal, PLANNING: crashAfter(normal.PLANNING!) })(delivery(taskId, "start"));
    await until(() => prisma.implementationPlan.count({ where: { taskId } }), "the plan to be stored");
    expect(await status(taskId)).toBe("PLANNING");
    // BullMQ redelivers the same job once the dead worker's lock lapses.
    expect(await processor(normal)(delivery(taskId, "start"))).toEqual({ status: "AWAITING_PLAN_APPROVAL" });

    // A reviewer approves version 1, as the API does.
    await prisma.implementationPlan.updateMany({ where: { taskId, version: 1 }, data: { status: "APPROVED", approvedAt: new Date(), reviewedById: userId } });
    await states.transition(taskId, TaskStatus.AWAITING_PLAN_APPROVAL, TaskStatus.GENERATING_PATCH, { reason: "plan_approved", version: 1 });

    // Patching: the commit and patch row exist, then the worker dies.
    void processor({ ...normal, GENERATING_PATCH: crashAfter(normal.GENERATING_PATCH!) })(delivery(taskId, "plan-v1-approved"));
    await until(() => prisma.patch.count({ where: { taskId } }), "the patch to be stored");
    expect(await status(taskId)).toBe("GENERATING_PATCH");
    // Checks: the verification is recorded, then the worker dies.
    void processor({ ...normal, RUNNING_CHECKS: crashAfter(passingChecks) })(delivery(taskId, "plan-v1-approved"));
    await until(async () => (await status(taskId)) === "RUNNING_CHECKS" && prisma.patch.count({ where: { taskId, status: "VERIFIED" } }), "the checks to pass");
    expect(await processor(normal)(delivery(taskId, "plan-v1-approved"))).toEqual({ status: "READY_FOR_REVIEW" });

    await states.transition(taskId, TaskStatus.READY_FOR_REVIEW, TaskStatus.OPENING_PR, { reason: "pull_request_requested", patchVersion: 1 });

    // Opening the PR: GitHub opens it, and the worker dies before the answer is recorded.
    const create = github.createPullRequest.bind(github);
    github.createPullRequest = async (...args) => {
      await create(...args);
      return dieHere();
    };
    void processor(stages(model, github))(delivery(taskId, "pr-v1"));
    await until(async () => github.pulls.length === 1, "GitHub to open the PR");
    expect(await prisma.pullRequest.count({ where: { taskId } })).toBe(0);
    github.createPullRequest = create;
    expect(await processor(normal)(delivery(taskId, "pr-v1"))).toEqual({ status: "PR_OPENED" });

    // One of everything, and the model was asked once per artifact.
    expect(await counts(taskId)).toEqual({ plans: 1, patches: 1, pullRequests: 1, failures: 0 });
    expect(model.prompts).toHaveLength(2);
    expect(github.pulls).toHaveLength(1);
    const patch = await prisma.patch.findFirstOrThrow({ where: { taskId } });
    const pushed = remoteBranches().filter((b) => b.startsWith(`${patch.branchName} `));
    expect(pushed).toEqual([`${patch.branchName} ${github.pulls[0]!.head.sha}`]);
    expect(execFileSync("git", ["-C", fixture.dir, "rev-list", "--count", `${fixture.commitSha}..${patch.branchName}`]).toString().trim()).toBe("1");
    // The worker that died while opening the PR left its checkout; the boot-time sweep is what removes it.
    expect(readdirSync(root)).toHaveLength(1);
    expect(await workspaces.sweep(0, Date.now() + 1_000)).toBe(1);
    expect(readdirSync(root)).toEqual([]);
  });

  it("deletes the pushed branch when the task is cancelled before the PR is opened", async () => {
    const taskId = await createTask();
    const github = new FakePullRequestGitHub(fixture.dir);
    const normal = stages(new ScriptedModel([planAnswer, patchAnswer]), github);
    expect(await processor(normal)(delivery(taskId, "start"))).toEqual({ status: "AWAITING_PLAN_APPROVAL" });
    await prisma.implementationPlan.updateMany({ where: { taskId, version: 1 }, data: { status: "APPROVED", approvedAt: new Date(), reviewedById: userId } });
    await states.transition(taskId, TaskStatus.AWAITING_PLAN_APPROVAL, TaskStatus.GENERATING_PATCH);
    expect(await processor(normal)(delivery(taskId, "plan-v1-approved"))).toEqual({ status: "READY_FOR_REVIEW" });
    await states.transition(taskId, TaskStatus.READY_FOR_REVIEW, TaskStatus.OPENING_PR);
    const patch = await prisma.patch.findFirstOrThrow({ where: { taskId } });

    // The user cancels while the branch is pushed and the PR request is in flight; the request then fails.
    github.createPullRequest = async () => {
      await states.transition(taskId, TaskStatus.OPENING_PR, TaskStatus.CANCELLED);
      await new Promise((r) => setTimeout(r, 300));
      throw new Error("The operation was aborted");
    };
    await processor(normal)(delivery(taskId, "pr-v1"));

    expect(await status(taskId)).toBe("CANCELLED");
    // The job returns as soon as it sees the cancellation; the stage finishes its cleanup right after.
    await until(async () => remoteBranches().every((b) => !b.startsWith(`${patch.branchName} `)), "the pushed branch to be deleted");
    await until(async () => readdirSync(root).length === 0, "the workspace to be removed");
    expect(github.calls).toContain(`deleteBranch ${patch.branchName}`);
    expect(await prisma.pullRequest.count({ where: { taskId } })).toBe(0);
    expect(await status(taskId)).toBe("CANCELLED");
  });

  const describeWithRedis = redisImagePresent() ? describe : describe.skip;

  describeWithRedis(`with a real Redis (${REDIS_IMAGE} in a container this suite owns)`, () => {
    const redis = new RedisContainer();
    const connections: Redis[] = [];
    const closers: Array<() => Promise<void>> = [];
    let queue: Queue<RunTaskJob>;

    const connect = () => {
      const c = new Redis(redis.url, { maxRetriesPerRequest: null });
      connections.push(c);
      return c;
    };

    function startWorker(stageMap: Partial<Record<TaskStatus, StageHandler>>, options: Partial<WorkerOptions> = {}) {
      const worker = new Worker<RunTaskJob, TaskJobResult>(QUEUES.AGENT_TASKS, processor(stageMap), { connection: connect(), ...TASK_WORKER_OPTIONS, ...options });
      // Errors while Redis is down are expected; the assertions look at outcomes.
      worker.on("error", () => undefined);
      closers.push(() => worker.close(true));
      return worker;
    }

    /** Enqueues as the API does, with a short backoff so retries happen within the test. */
    const enqueue = (taskId: string) =>
      queue.add(JOBS.RUN_TASK, { taskId }, { jobId: taskJobId(taskId, "start"), attempts: 3, backoff: { type: "fixed", delay: 200 }, removeOnComplete: false, removeOnFail: false });

    const finished = (jobId: string) =>
      until(async () => {
        const state = await queue.getJobState(jobId);
        if (state !== "completed" && state !== "failed") return null;
        // Read the job after it settled, so its return value is there.
        return { job: (await queue.getJob(jobId))!, state };
      }, `job ${jobId} to finish`, 60_000);

    beforeAll(async () => {
      await redis.start();
      queue = new Queue<RunTaskJob>(QUEUES.AGENT_TASKS, { connection: connect() });
    });

    afterEach(async () => {
      for (const close of closers.splice(0)) await close().catch(() => undefined);
    });

    afterAll(async () => {
      await queue.close().catch(() => undefined);
      for (const c of connections) c.disconnect();
      redis.remove();
    });

    it("hands a job whose worker died to another worker, which resumes it from the stored plan", async () => {
      const taskId = await createTask();
      const github = new FakePullRequestGitHub(fixture.dir);
      const first = new ScriptedModel([planAnswer]);
      const stalls = { lockDuration: 1_000, stalledInterval: 500, maxStalledCount: 2 };

      const doomed = startWorker({ ...stages(first, github), PLANNING: crashAfter(stages(first, github).PLANNING!) }, stalls);
      await enqueue(taskId);
      await until(() => prisma.implementationPlan.count({ where: { taskId } }), "the plan to be stored");
      // The process is gone: no more lock renewals, nothing completes.
      await doomed.close(true);

      const second = new ScriptedModel([]);
      startWorker(stages(second, github), stalls);
      const { job, state } = await finished(taskJobId(taskId, "start"));

      expect(state).toBe("completed");
      expect(job.returnvalue).toEqual({ status: "AWAITING_PLAN_APPROVAL" });
      expect(second.prompts).toHaveLength(0);
      expect(await counts(taskId)).toEqual({ plans: 1, patches: 0, pullRequests: 0, failures: 0 });
      expect(await status(taskId)).toBe("AWAITING_PLAN_APPROVAL");
    });

    it("finishes a job that was running while Redis restarted, without corrupting the task", async () => {
      const taskId = await createTask();
      const github = new FakePullRequestGitHub(fixture.dir);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let called = 0;
      const model = new ScriptedModel([
        async () => {
          called++;
          await gate;
          return planAnswer;
        },
      ]);
      startWorker(stages(model, github));
      await enqueue(taskId);
      await until(async () => called === 1, "the model call to start");

      await redis.restart();
      release();
      const { job, state } = await finished(taskJobId(taskId, "start"));

      expect(state).toBe("completed");
      expect(job.returnvalue).toEqual({ status: "AWAITING_PLAN_APPROVAL" });
      expect(called).toBe(1);
      expect(await counts(taskId)).toEqual({ plans: 1, patches: 0, pullRequests: 0, failures: 0 });
      const transitions = await prisma.taskEvent.findMany({ where: { taskId, eventType: "status_changed" } });
      expect(transitions.map((e) => `${e.fromStatus}->${e.toStatus}`)).toEqual(["PLANNING->AWAITING_PLAN_APPROVAL"]);
    });

    it("retries a stage that lost its database connection, and the retry completes the task", async () => {
      const taskId = await createTask();
      const github = new FakePullRequestGitHub(fixture.dir);
      // Nothing listens on port 1: every query fails to connect, as during a database outage.
      const unreachable = new PrismaClient({ datasourceUrl: "postgresql://codepilot:codepilot@127.0.0.1:1/codepilot?connect_timeout=2" });
      const model = new ScriptedModel([planAnswer]);
      const outage = stages(model, github, unreachable).PLANNING!;
      const healthy = stages(model, github).PLANNING!;
      let deliveries = 0;
      startWorker({ ...stages(model, github), PLANNING: (ctx) => (++deliveries === 1 ? outage(ctx) : healthy(ctx)) });

      await enqueue(taskId);
      const { job, state } = await finished(taskJobId(taskId, "start"));
      await unreachable.$disconnect();

      expect(state).toBe("completed");
      // Both deliveries count as attempts: the failed one and the one that completed.
      expect(job.attemptsMade).toBe(2);
      expect(job.returnvalue).toEqual({ status: "AWAITING_PLAN_APPROVAL" });
      expect(deliveries).toBe(2);
      expect(await counts(taskId)).toEqual({ plans: 1, patches: 0, pullRequests: 0, failures: 0 });
      const retry = await prisma.taskEvent.findFirstOrThrow({ where: { taskId, eventType: "stage_retry_scheduled" } });
      expect(retry.payload).toMatchObject({ status: "PLANNING", attempt: 1 });
    });
  });
});
