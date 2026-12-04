import { Injectable } from "@nestjs/common";
import type { ListTasksQuery, TaskListItem, TaskPage, TaskSortField, TaskStatusGroup, TaskSummary } from "@codepilot/contracts";
import { TASK_STATUS_GROUPS, TASK_STATUS_GROUP_NAMES, statusGroupOf } from "@codepilot/contracts";
import type { AgentTask, Issue, Prisma, Repository } from "@prisma/client";
import { decodeCursor, encodeCursor, keysetAfter } from "../common/cursor";
import { PrismaService } from "../prisma/prisma.service";

export type TaskRow = AgentTask & { repository: Repository; issue: Issue | null };

/** The issue number and title, or the first line of the description. */
export function taskTitle(task: { description: string | null; issue: { githubIssueNumber: number; title: string } | null }): string {
  if (task.issue) return `#${task.issue.githubIssueNumber} ${task.issue.title}`;
  return (task.description ?? "").split("\n")[0]!.slice(0, 120);
}

export function toSummary(task: TaskRow): TaskSummary {
  return {
    id: task.id,
    repositoryId: task.repositoryId,
    repositoryFullName: `${task.repository.owner}/${task.repository.name}`,
    issueId: task.issueId,
    title: taskTitle(task),
    status: task.status,
    baseSha: task.baseSha,
    branchName: task.branchName,
    failureReason: task.failureReason,
    createdAt: task.createdAt.toISOString(),
    startedAt: task.startedAt?.toISOString() ?? null,
    completedAt: task.completedAt?.toISOString() ?? null,
  };
}

/** Tasks a user may see: on repositories they can access on GitHub that are still installed. */
export function visibleTasks(userId: string): Prisma.AgentTaskWhereInput {
  return { repository: { removedAt: null, access: { some: { userId } } } };
}

/** The column behind each sort field. `updatedAt` is last_event_at, kept by a database trigger. */
const SORT_COLUMNS = { createdAt: "createdAt", updatedAt: "lastEventAt" } as const satisfies Record<TaskSortField, keyof AgentTask>;

const listInclude = {
  repository: true,
  issue: true,
  pullRequests: { select: { githubPrNumber: true, githubPrUrl: true, status: true } },
} satisfies Prisma.AgentTaskInclude;

/**
 * Task lists for the task page, the dashboard, and repository pages. Every
 * query starts from what the user can see, so the lists never disagree with
 * the task detail about visibility.
 */
@Injectable()
export class TaskLister {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One page in the requested order, with id as the tie-breaker so the order
   * is total and pages never overlap or skip. The cursor carries the sort
   * key and id of the page's last task and is only valid for the same sort.
   */
  async page(userId: string, query: ListTasksQuery): Promise<TaskPage> {
    const column = SORT_COLUMNS[query.sort];
    const cursor = query.cursor ? decodeCursor(query.cursor, query.sort, query.order, ["date"]) : null;
    const where: Prisma.AgentTaskWhereInput = {
      AND: [
        visibleTasks(userId),
        query.repositoryId ? { repositoryId: query.repositoryId } : {},
        query.group ? { status: { in: [...TASK_STATUS_GROUPS[query.group]] } } : {},
        cursor
          ? keysetAfter<Prisma.AgentTaskWhereInput>(
              [
                { where: (f) => ({ [column]: f }), value: cursor.keys[0]! },
                { where: (f) => ({ id: f }), value: cursor.id },
              ],
              query.order,
            )
          : {},
      ],
    };
    const rows = await this.prisma.agentTask.findMany({
      where,
      include: listInclude,
      orderBy: [{ [column]: query.order }, { id: query.order }],
      take: query.limit + 1,
    });
    const more = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);
    const last = pageRows[pageRows.length - 1];
    return {
      items: await this.toItems(pageRows),
      nextCursor: more && last ? encodeCursor(query.sort, query.order, [last[column]], last.id) : null,
    };
  }

  /** Items in the given order; `where` is combined with the visibility rule. */
  async items(userId: string, where: Prisma.AgentTaskWhereInput, orderBy: Prisma.AgentTaskOrderByWithRelationInput, take: number): Promise<TaskListItem[]> {
    const rows = await this.prisma.agentTask.findMany({ where: { AND: [visibleTasks(userId), where] }, include: listInclude, orderBy, take });
    return this.toItems(rows);
  }

  /** Visible tasks per status group, every group present. */
  async counts(userId: string, where: Prisma.AgentTaskWhereInput = {}): Promise<Record<TaskStatusGroup, number>> {
    const grouped = await this.prisma.agentTask.groupBy({ by: ["status"], where: { AND: [visibleTasks(userId), where] }, _count: { _all: true } });
    const counts = Object.fromEntries(TASK_STATUS_GROUP_NAMES.map((g) => [g, 0])) as Record<TaskStatusGroup, number>;
    for (const row of grouped) counts[statusGroupOf(row.status)] += row._count._all;
    return counts;
  }

  /** Adds the cost of each task with one grouped query, not one per task. */
  private async toItems(rows: Array<Prisma.AgentTaskGetPayload<{ include: typeof listInclude }>>): Promise<TaskListItem[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const costs = await this.prisma.usageRecord.groupBy({ by: ["taskId"], where: { taskId: { in: ids } }, _sum: { estimatedCost: true } });
    const cost = new Map(costs.map((c) => [c.taskId, Number(c._sum.estimatedCost ?? 0)]));

    return rows.map((row) => {
      const pr = row.pullRequests[0];
      return {
        ...toSummary(row),
        group: statusGroupOf(row.status),
        // The newest event's time (or creation), maintained in the row so lists can sort by it.
        updatedAt: row.lastEventAt.toISOString(),
        pullRequest: pr ? { number: pr.githubPrNumber, url: pr.githubPrUrl, status: pr.status } : null,
        estimatedCostUsd: cost.get(row.id) ?? 0,
      };
    });
  }
}
