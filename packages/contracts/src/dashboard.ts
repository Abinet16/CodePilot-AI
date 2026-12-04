import { z } from "zod";
import { ProjectProfileSchema } from "./analysis";
import { TaskSummarySchema } from "./api";
import { CursorSchema, IsoDateTimeSchema, SortOrderSchema, pageLimitSchema, pageSchema } from "./pagination";
import { PullRequestStatusSchema } from "./pull-request";
import { RepositorySummarySchema } from "./repositories";
import { TaskStatus, TaskStatusSchema } from "./task-status";

/**
 * How the dashboard groups task statuses. "review" is where the agent waits
 * for a person; "active" is where the agent is working.
 */
export const TASK_STATUS_GROUPS = {
  review: [TaskStatus.AWAITING_PLAN_APPROVAL, TaskStatus.READY_FOR_REVIEW],
  active: [
    TaskStatus.QUEUED,
    TaskStatus.ANALYZING,
    TaskStatus.PLANNING,
    TaskStatus.GENERATING_PATCH,
    TaskStatus.RUNNING_CHECKS,
    TaskStatus.REPAIRING,
    TaskStatus.OPENING_PR,
  ],
  done: [TaskStatus.PR_OPENED],
  failed: [TaskStatus.FAILED],
  cancelled: [TaskStatus.CANCELLED],
} as const satisfies Record<string, readonly TaskStatus[]>;

export type TaskStatusGroup = keyof typeof TASK_STATUS_GROUPS;
export const TASK_STATUS_GROUP_NAMES = Object.keys(TASK_STATUS_GROUPS) as [TaskStatusGroup, ...TaskStatusGroup[]];
export const TaskStatusGroupSchema = z.enum(TASK_STATUS_GROUP_NAMES);

export function statusGroupOf(status: TaskStatus): TaskStatusGroup {
  return TASK_STATUS_GROUP_NAMES.find((g) => (TASK_STATUS_GROUPS[g] as readonly TaskStatus[]).includes(status))!;
}

/** Task counts per status group; every group is present. */
export const TaskCountsSchema = z.record(TaskStatusGroupSchema, z.number().int().nonnegative());

/** `createdAt`: when the task was created. `updatedAt`: its last activity (newest task event). */
export const TASK_SORT_FIELDS = ["createdAt", "updatedAt"] as const;
export type TaskSortField = (typeof TASK_SORT_FIELDS)[number];

/** Query string of GET /tasks. Unknown parameters are rejected rather than ignored. */
export const ListTasksQuerySchema = z
  .object({
    repositoryId: z.string().uuid().optional(),
    group: TaskStatusGroupSchema.optional(),
    sort: z.enum(TASK_SORT_FIELDS).default("createdAt"),
    order: SortOrderSchema.default("desc"),
    /** Opaque, from the previous page's nextCursor, and only valid with the same sort and order. */
    cursor: CursorSchema.optional(),
    limit: pageLimitSchema(25, 100),
  })
  .strict();

export type ListTasksQuery = z.infer<typeof ListTasksQuerySchema>;

export const TaskListItemSchema = TaskSummarySchema.extend({
  group: TaskStatusGroupSchema,
  /** When the task last changed: its newest event. */
  updatedAt: IsoDateTimeSchema,
  pullRequest: z.object({ number: z.number().int().positive(), url: z.string(), status: PullRequestStatusSchema }).nullable(),
  estimatedCostUsd: z.number().nonnegative(),
});

export type TaskListItem = z.infer<typeof TaskListItemSchema>;

export const TaskPageSchema = pageSchema(TaskListItemSchema);
export type TaskPage = z.infer<typeof TaskPageSchema>;

export const UsageTotalsByKeySchema = z.object({
  key: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  calls: z.number().int().nonnegative(),
});

export type UsageTotalsByKey = z.infer<typeof UsageTotalsByKeySchema>;

/** The signed-in user's own model usage over a window of days. */
export const UsageReportSchema = z.object({
  days: z.number().int().positive(),
  since: IsoDateTimeSchema,
  totals: UsageTotalsByKeySchema.omit({ key: true }),
  /** One entry per UTC day in the window, oldest first, including days with no usage. */
  daily: z.array(UsageTotalsByKeySchema),
  byModel: z.array(UsageTotalsByKeySchema),
  byProvider: z.array(UsageTotalsByKeySchema),
  byRepository: z.array(UsageTotalsByKeySchema),
});

export type UsageReport = z.infer<typeof UsageReportSchema>;

export const UsageQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).strict();
export type UsageQuery = z.infer<typeof UsageQuerySchema>;

/** The repository a dashboard entry belongs to. */
const RepositoryRefSchema = z.object({ id: z.uuid(), fullName: z.string() });

/** A pull request the agent opened, for the dashboard's recent list. */
export const RecentPullRequestSchema = z.object({
  number: z.number().int().positive(),
  /** The task's title (the issue title or the first line of the description). */
  title: z.string(),
  url: z.string(),
  status: PullRequestStatusSchema,
  repository: RepositoryRefSchema,
  taskId: z.uuid(),
  /** GitHub's last update of the pull request as last seen, or when it was opened. */
  updatedAt: IsoDateTimeSchema,
});

export type RecentPullRequest = z.infer<typeof RecentPullRequestSchema>;

/** One task event (a status change or a pull request update) for the dashboard's activity feed. */
export const ActivityEntrySchema = z.object({
  id: z.uuid(),
  eventType: z.string(),
  fromStatus: TaskStatusSchema.nullable(),
  toStatus: TaskStatusSchema.nullable(),
  task: z.object({ id: z.uuid(), title: z.string() }),
  repository: RepositoryRefSchema,
  createdAt: IsoDateTimeSchema,
});

export type ActivityEntry = z.infer<typeof ActivityEntrySchema>;

/** Sizes of the dashboard's bounded lists. */
export const DASHBOARD_LIMITS = { needsReview: 10, recent: 10, recentPullRequests: 5, recentActivity: 15 } as const;

export const DashboardResponseSchema = z.object({
  counts: TaskCountsSchema,
  /** Tasks waiting on a person, oldest first: the reviewer's queue. */
  needsReview: z.array(TaskListItemSchema).max(DASHBOARD_LIMITS.needsReview),
  recent: z.array(TaskListItemSchema).max(DASHBOARD_LIMITS.recent),
  pullRequests: z.record(PullRequestStatusSchema, z.number().int().nonnegative()),
  /** The newest pull requests on visible tasks, newest first. */
  recentPullRequests: z.array(RecentPullRequestSchema).max(DASHBOARD_LIMITS.recentPullRequests),
  /** The newest task events on visible tasks, newest first. */
  recentActivity: z.array(ActivityEntrySchema).max(DASHBOARD_LIMITS.recentActivity),
  repositories: z.object({ visible: z.number().int().nonnegative(), enabled: z.number().int().nonnegative() }),
  usage: z.object({
    days: z.number().int().positive(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().nonnegative(),
  }),
});

export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;

export const RepositoryDetailSchema = RepositorySummarySchema.extend({
  latestSnapshot: z
    .object({
      commitSha: z.string(),
      indexedAt: IsoDateTimeSchema,
      primaryLanguage: ProjectProfileSchema.shape.primaryLanguage,
      packageManager: ProjectProfileSchema.shape.packageManager,
      testFrameworks: z.array(z.string()),
      indexedFiles: z.number().int().nonnegative(),
    })
    .nullable(),
  checksConfigured: z.boolean(),
  openIssues: z.number().int().nonnegative(),
  taskCounts: TaskCountsSchema,
  recentTasks: z.array(TaskListItemSchema),
});

export type RepositoryDetail = z.infer<typeof RepositoryDetailSchema>;
