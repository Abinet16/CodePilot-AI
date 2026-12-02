import { JOBS, TaskStatus } from "@codepilot/contracts";
import type { RunTaskJob } from "@codepilot/contracts";
import type { Logger } from "@codepilot/observability";
import { withLogContext, withSpan } from "@codepilot/observability";
import type { PrismaClient } from "@prisma/client";
import type { Job, WorkerOptions } from "bullmq";
import { watchForCancellation } from "./cancellation";
import type { StageHandler } from "./pipeline";
import { runPipeline } from "./pipeline";
import { StaleTransitionError, TaskStateStore } from "./task-state";

/**
 * Stall handling for the agent-tasks worker. A job whose worker died is handed
 * to another worker once its lock lapses; the pipeline resumes it from the
 * persisted status. A job that stalls more than maxStalledCount times fails.
 */
export const TASK_WORKER_OPTIONS = { lockDuration: 60_000, maxStalledCount: 2 } satisfies Partial<WorkerOptions>;

export interface TaskProcessorDeps {
  prisma: PrismaClient;
  stages: Partial<Record<TaskStatus, StageHandler>>;
  stageTimeoutsMs: Partial<Record<TaskStatus, number>>;
  cancellationPollMs: number;
  log: Logger;
}

export type TaskJobResult = { status: TaskStatus | "superseded" };

/** The agent-tasks job handler: runs the pipeline for the job's task from its persisted status. */
export function createTaskProcessor(deps: TaskProcessorDeps): (job: Job<RunTaskJob>) => Promise<TaskJobResult> {
  const { prisma, log } = deps;
  const store = new TaskStateStore(prisma);
  const loadStatus = async (id: string) => (await prisma.agentTask.findUniqueOrThrow({ where: { id } })).status;

  return (job) =>
    withLogContext({ jobId: job.id, taskId: job.data.taskId }, () =>
      withSpan("task.job", { "codepilot.task.id": job.data.taskId, "messaging.message.id": job.id ?? "", "codepilot.job.attempt": job.attemptsMade + 1 }, async (span) => {
        if (job.name !== JOBS.RUN_TASK) throw new Error(`Unknown job ${job.name}`);
        const { taskId } = job.data;
        log.info({ attempt: job.attemptsMade + 1 }, "job started");
        const controller = new AbortController();
        const stopWatching = watchForCancellation(taskId, loadStatus, controller, deps.cancellationPollMs);
        try {
          const final = await runPipeline(
            taskId,
            {
              stages: deps.stages,
              stageTimeoutsMs: deps.stageTimeoutsMs,
              loadStatus,
              transition: (id, from, to) => store.transition(id, from, to),
              fail: (id, from, reason) => store.fail(id, from, reason),
              canRetry: job.attemptsMade + 1 < (job.opts.attempts ?? 1),
              onRetry: async (id, status, reason) => {
                await prisma.taskEvent.create({
                  data: { taskId: id, eventType: "stage_retry_scheduled", payload: { status, reason, attempt: job.attemptsMade + 1 } },
                });
              },
            },
            controller.signal,
          );
          span.setAttribute("codepilot.task.status", final);
          log.info({ status: final, cancelled: controller.signal.aborted }, "job finished");
          return { status: final };
        } catch (err) {
          // Someone else (a cancel request or another worker) moved the task. Not a job failure.
          if (err instanceof StaleTransitionError) {
            log.info("task was moved by someone else; job superseded");
            return { status: "superseded" };
          }
          throw err;
        } finally {
          stopWatching();
        }
      }),
    );
}
