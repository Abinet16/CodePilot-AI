import { z } from "zod";
import { ContextPackageSchema } from "./analysis";
import { TestRunSummarySchema } from "./checks";
import { IsoDateTimeSchema } from "./pagination";
import { PatchSummarySchema } from "./patch";
import { PlanSummarySchema } from "./plan";
import { PullRequestSummarySchema } from "./pull-request";
import { TaskStatusSchema } from "./task-status";

export const CreateTaskRequestSchema = z
  .object({
    repositoryId: z.string().uuid(),
    issueId: z.string().uuid().optional(),
    /** Free-form task description when not driven by a GitHub issue. */
    description: z.string().min(10).max(10_000).optional(),
    requirePlanApproval: z.boolean().default(true),
  })
  .strict()
  .refine((v) => v.issueId !== undefined || v.description !== undefined, {
    message: "Either issueId or description is required",
  });

export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

export const TaskSummarySchema = z.object({
  id: z.uuid(),
  repositoryId: z.uuid(),
  repositoryFullName: z.string(),
  issueId: z.uuid().nullable(),
  /** The issue title, or the first line of the description. */
  title: z.string(),
  status: TaskStatusSchema,
  baseSha: z.string().nullable(),
  branchName: z.string().nullable(),
  failureReason: z.string().nullable(),
  createdAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable(),
  completedAt: IsoDateTimeSchema.nullable(),
});

export type TaskSummary = z.infer<typeof TaskSummarySchema>;

export const TaskEventSummarySchema = z.object({
  id: z.uuid(),
  eventType: z.string(),
  fromStatus: TaskStatusSchema.nullable(),
  toStatus: TaskStatusSchema.nullable(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: IsoDateTimeSchema,
});

export type TaskEventSummary = z.infer<typeof TaskEventSummarySchema>;

/** Mirrors RunStatus in the Prisma schema. */
export const RUN_STATUSES = ["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"] as const;

/** One bounded model call made for a task, e.g. a planning attempt. */
export const AgentRunSummarySchema = z.object({
  attemptNumber: z.number().int().positive(),
  stage: TaskStatusSchema,
  model: z.string(),
  status: z.enum(RUN_STATUSES),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  error: z.string().nullable(),
  startedAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.nullable(),
});

export type AgentRunSummary = z.infer<typeof AgentRunSummarySchema>;

/** GET /tasks/:id/runs: every model call of the task, oldest attempt first. */
export const AgentRunListSchema = z.array(AgentRunSummarySchema);
export type AgentRunList = z.infer<typeof AgentRunListSchema>;

export const UsageTotalsSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** US dollars, from the list price of each model actually used. */
  estimatedCostUsd: z.number().nonnegative(),
});

export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

export const TaskDetailSchema = TaskSummarySchema.extend({
  description: z.string().nullable(),
  issue: z.object({ number: z.number().int().positive(), title: z.string(), state: z.enum(["OPEN", "CLOSED"]) }).nullable(),
  requirePlanApproval: z.boolean(),
  /** Present once ANALYZING has completed. */
  analysis: ContextPackageSchema.nullable(),
  /** Oldest first; the last one is the current plan. */
  plans: z.array(PlanSummarySchema),
  /** Oldest first. Diffs are fetched one version at a time. */
  patches: z.array(PatchSummarySchema),
  /** Sandbox verifications, oldest first, each linked to the patch version it checked. */
  checks: z.array(TestRunSummarySchema),
  /** The draft PR, once OPENING_PR has completed. */
  pullRequest: PullRequestSummarySchema.nullable(),
  runs: z.array(AgentRunSummarySchema),
  usage: UsageTotalsSchema,
  events: z.array(TaskEventSummarySchema),
});

export type TaskDetail = z.infer<typeof TaskDetailSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  checks: z.record(z.string(), z.enum(["ok", "error"])),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
