import type { TaskListItem } from "@codepilot/contracts";
import Badge from "antd/es/badge";
import Link from "next/link";
import { DataTable } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { formatUsd, humanize, relativeTime } from "@/lib/format";
import { StatusBadge } from "./status-badge";

const COLUMNS = [
  { title: "Task", key: "task" },
  { title: "Repository", key: "repository" },
  { title: "Status", key: "status" },
  { title: "Pull request", key: "pullRequest" },
  { title: "Cost", key: "cost", align: "right" as const },
];

/**
 * Task rows for the dashboard, the task list, and repository pages. Cells are
 * rendered here on the server, so the client table gets no task logic and
 * contracts stay out of the browser bundle. Titles are untrusted text, rendered as text.
 */
export function TaskTable({ tasks, showRepository = true, empty }: { tasks: TaskListItem[]; showRepository?: boolean; empty: string }) {
  if (tasks.length === 0) return <EmptyState description={empty} />;
  const rows = tasks.map((task) => ({
    key: task.id,
    cells: {
      task: (
        <>
          {task.group === "review" && <Badge status="warning" className="me-1.5" aria-hidden />}
          <Link href={`/tasks/${task.id}`}>{task.title || "Untitled task"}</Link>
          <div className="text-xs text-muted" title={new Date(task.updatedAt).toLocaleString()}>
            updated {relativeTime(task.updatedAt)}
          </div>
        </>
      ),
      repository: (
        <Link href={`/repositories/${task.repositoryId}`} className="text-muted">
          {task.repositoryFullName}
        </Link>
      ),
      status: <StatusBadge status={task.status} />,
      pullRequest: task.pullRequest ? (
        <a href={task.pullRequest.url} target="_blank" rel="noreferrer">
          #{task.pullRequest.number}
          <span className="text-xs text-muted"> {humanize(task.pullRequest.status)}</span>
        </a>
      ) : (
        <span className="text-muted">–</span>
      ),
      cost: <span className="tabular-nums whitespace-nowrap">{formatUsd(task.estimatedCostUsd)}</span>,
    },
  }));
  return <DataTable columns={showRepository ? COLUMNS : COLUMNS.filter((c) => c.key !== "repository")} rows={rows} />;
}
