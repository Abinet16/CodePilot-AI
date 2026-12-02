import type { TaskDetail } from "@codepilot/contracts";
import Steps from "antd/es/steps";
import { type StageState, buildProgress, describeStageTime } from "@/lib/progress";

const STATE_LABELS = {
  done: "done",
  current: "in progress",
  failed: "failed here",
  cancelled: "cancelled here",
  skipped: "skipped",
  upcoming: "not started",
} as const;

const STEP_STATUS: Record<StageState, "finish" | "process" | "error" | "wait"> = {
  done: "finish",
  current: "process",
  failed: "error",
  cancelled: "error",
  skipped: "wait",
  upcoming: "wait",
};

/** Where the task is in the pipeline, with the time spent in each stage. Scrolls sideways on narrow screens. */
export function ProgressStepper({ task }: { task: Pick<TaskDetail, "status" | "createdAt" | "events"> }) {
  const stages = buildProgress(task);
  return (
    <div className="mt-4 overflow-x-auto pb-2" role="group" aria-label="Task progress" tabIndex={0}>
      <Steps
        size="small"
        titlePlacement="vertical"
        responsive={false}
        className="min-w-[860px]"
        items={stages.map((stage) => ({
          key: stage.status,
          "data-state": stage.state,
          "aria-current": stage.state === "current" ? "step" : undefined,
          className: stage.state === "skipped" ? "opacity-60" : undefined,
          status: STEP_STATUS[stage.state],
          title: (
            <>
              {stage.label}
              <span className="sr-only"> ({STATE_LABELS[stage.state]})</span>
            </>
          ),
          content: <span className="text-xs">{describeStageTime(stage) ?? STATE_LABELS[stage.state]}</span>,
        }))}
      />
    </div>
  );
}
