/**
 * Resolves true when `work` settles within `timeoutMs`, false when the time
 * runs out first. Rejections count as settled: shutdown carries on either way.
 */
export async function settlesWithin(work: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      work.then(
        () => true,
        () => true,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ShutdownStep {
  name: string;
  run: () => Promise<unknown>;
}

export interface ShutdownPlan {
  /** Stops taking jobs and waits for the running ones (BullMQ `Worker.close()`). */
  drain: () => Promise<unknown>;
  /** How long running jobs may take to finish. Keep it below the orchestrator's grace period (docker stop -t). */
  drainTimeoutMs: number;
  /** Connections and exporters to close afterwards, in order. Each gets `stepTimeoutMs`. */
  steps: ShutdownStep[];
  stepTimeoutMs?: number;
  onDrainTimeout?: () => void;
  onStepError?: (name: string, err: unknown) => void;
}

/**
 * Graceful shutdown for the worker. Running jobs get `drainTimeoutMs` to
 * finish. A job still running after that is abandoned, not failed: the process
 * exits without releasing its lock, the lock lapses, and BullMQ's stalled-job
 * check hands the job to another (or the restarted) worker, where the pipeline
 * resumes from the task's stored status. Every state change is a database
 * transaction, so stopping mid-stage never leaves a half-written transition.
 *
 * Returns whether the jobs drained in time.
 */
export async function shutdownGracefully(plan: ShutdownPlan): Promise<boolean> {
  const drained = await settlesWithin(plan.drain(), plan.drainTimeoutMs);
  if (!drained) plan.onDrainTimeout?.();
  for (const step of plan.steps) {
    try {
      const done = await settlesWithin(
        step.run().catch((err: unknown) => {
          plan.onStepError?.(step.name, err);
        }),
        plan.stepTimeoutMs ?? 5_000,
      );
      if (!done) plan.onStepError?.(step.name, new Error("timed out"));
    } catch (err) {
      plan.onStepError?.(step.name, err);
    }
  }
  return drained;
}
