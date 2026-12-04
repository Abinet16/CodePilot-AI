import {
  ActivityEntrySchema,
  AgentRunListSchema,
  AgentRunSummarySchema,
  AuditLogEntrySchema,
  ContextPackageSchema,
  InstallationSummarySchema,
  IssueSummarySchema,
  IssueSyncStateSchema,
  PatchSummarySchema,
  PlanSummarySchema,
  PullRequestSummarySchema,
  RecentPullRequestSchema,
  TaskEventSummarySchema,
  TaskListItemSchema,
  TestRunSummarySchema,
  UsageTotalsByKeySchema,
  ApprovePlanRequestSchema,
  AuditLogPageSchema,
  CreateTaskRequestSchema,
  CurrentUserSchema,
  DashboardResponseSchema,
  HealthResponseSchema,
  InstallationListSchema,
  IssuePageSchema,
  ListAuditLogsQuerySchema,
  ListIssuesQuerySchema,
  ListRepositoriesQuerySchema,
  ListTasksQuerySchema,
  MIN_PERMISSION_TO_CONFIGURE_CHECKS,
  MIN_PERMISSION_TO_ENABLE,
  OpenPullRequestRequestSchema,
  PatchDetailSchema,
  RepositoryChecksResponseSchema,
  RepositoryChecksSchema,
  RepositoryDetailSchema,
  RepositoryPageSchema,
  RepositoryPermission,
  RepositorySummarySchema,
  RequestPlanChangesRequestSchema,
  TaskDetailSchema,
  TaskPageSchema,
  UpdateRepositoryRequestSchema,
  UpdateUserSettingsRequestSchema,
  UsageQuerySchema,
  UsageReportSchema,
  UserSettingsSchema,
} from "@codepilot/contracts";
import { z } from "zod";
import type { RateLimitPolicy } from "../rate-limit/rate-limit.decorator";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * How a caller proves who it is: no credentials, the cp_session cookie, the
 * GitHub webhook HMAC signature, or the short-lived OAuth state cookie.
 */
export type RouteAuth = "none" | "session" | "webhook-signature" | "oauth-state";

/** A documented response with a JSON body (or none). */
export interface ResponseSpec {
  description: string;
  schema?: z.ZodType;
  /** A 302 to the Location header; no body. */
  redirect?: boolean;
}

/**
 * One API route as documented in the OpenAPI document. Every route Nest
 * serves has exactly one entry; a test compares this list, its rate-limit
 * policies, and its guards with what the controllers declare.
 */
export interface ApiRoute {
  method: HttpMethod;
  /** Full path with Nest's `:param` syntax, e.g. "/api/tasks/:id". */
  path: string;
  operationId: string;
  tag: string;
  summary: string;
  description?: string;
  auth: RouteAuth;
  /** The GitHub permission needed on the repository the route acts on. Without access the route answers 404. */
  permission?: RepositoryPermission;
  /** The limiter counter the route uses; "none" for the unthrottled health checks. */
  rateLimit: RateLimitPolicy | "none";
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** The success response, keyed by status. */
  responses: Record<number, ResponseSpec>;
  /** Error statuses this route documents, besides the ones every route gets (see document.ts). */
  errors?: number[];
}

/** Statuses and bodies shared by the route list. */
const id = z.object({ id: z.uuid() });
const patchVersion = z.object({ id: z.uuid(), version: z.coerce.number().int().positive() });

export const WebhookResultSchema = z.object({ outcome: z.enum(["processed", "ignored", "duplicate"]) });

/** The OpenAPI document itself is described as an open JSON object. */
export const OpenApiDocumentSchema = z.object({ openapi: z.string() }).loose();

const redirect = (description: string): Record<number, ResponseSpec> => ({ 302: { description, redirect: true } });
const json = (schema: z.ZodType, description = "OK", status = 200): Record<number, ResponseSpec> => ({ [status]: { description, schema } });

export const API_ROUTES: ApiRoute[] = [
  // Health
  {
    method: "GET",
    path: "/api/health",
    operationId: "getHealth",
    tag: "health",
    summary: "Readiness: PostgreSQL and Redis answer",
    auth: "none",
    rateLimit: "none",
    responses: { 200: { description: "Ready", schema: HealthResponseSchema }, 503: { description: "A dependency is down", schema: HealthResponseSchema } },
  },
  {
    method: "GET",
    path: "/api/health/live",
    operationId: "getLiveness",
    tag: "health",
    summary: "Liveness: the process answers",
    auth: "none",
    rateLimit: "none",
    responses: json(HealthResponseSchema, "Alive"),
  },
  {
    method: "GET",
    path: "/api/openapi.json",
    operationId: "getOpenApiDocument",
    tag: "meta",
    summary: "This OpenAPI 3.1 document",
    description: "Public: it describes the API and contains no data.",
    auth: "none",
    rateLimit: "default",
    responses: json(OpenApiDocumentSchema, "The OpenAPI document"),
  },

  // Authentication
  {
    method: "GET",
    path: "/api/auth/github/login",
    operationId: "startGithubLogin",
    tag: "auth",
    summary: "Start GitHub sign-in",
    description: "Sets a 10-minute `cp_oauth_state` cookie and redirects to GitHub. `returnTo` must be a same-origin path, otherwise `/` is used.",
    auth: "none",
    rateLimit: "auth",
    query: z.object({ returnTo: z.string().optional() }),
    responses: redirect("Redirect to GitHub's authorization page"),
    errors: [503],
  },
  {
    method: "GET",
    path: "/api/auth/github/callback",
    operationId: "completeGithubLogin",
    tag: "auth",
    summary: "GitHub OAuth callback",
    description:
      "Verifies `state`, exchanges the code, upserts the user, syncs repository access, sets `cp_session`, and redirects to `WEB_ORIGIN + returnTo`. `?error=` from GitHub redirects to `/?login=denied`.",
    auth: "oauth-state",
    rateLimit: "auth",
    query: z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }),
    responses: redirect("Signed in (or denied); redirect to the dashboard"),
    errors: [502],
  },
  {
    method: "POST",
    path: "/api/auth/logout",
    operationId: "logout",
    tag: "auth",
    summary: "Revoke the session and clear the cookie",
    auth: "none",
    rateLimit: "default",
    responses: { 204: { description: "Signed out (also when there was no session)" } },
  },
  {
    method: "GET",
    path: "/api/auth/me",
    operationId: "getCurrentUser",
    tag: "auth",
    summary: "The signed-in user",
    auth: "session",
    rateLimit: "default",
    responses: json(CurrentUserSchema),
  },

  // GitHub
  {
    method: "GET",
    path: "/api/github/install",
    operationId: "installGithubApp",
    tag: "github",
    summary: "Redirect to the app's installation page on GitHub",
    auth: "session",
    rateLimit: "default",
    responses: redirect("Redirect to GitHub"),
    errors: [503],
  },
  {
    method: "GET",
    path: "/api/github/setup",
    operationId: "githubSetup",
    tag: "github",
    summary: "GitHub's post-install Setup URL",
    description: "Ignores `installation_id` (attacker-controllable) and re-runs sign-in to re-sync access.",
    auth: "none",
    rateLimit: "default",
    query: z.object({ installation_id: z.string().optional(), setup_action: z.string().optional() }),
    responses: redirect("Redirect to sign-in"),
  },
  {
    method: "POST",
    path: "/api/github/webhooks",
    operationId: "receiveGithubWebhook",
    tag: "github",
    summary: "GitHub webhook receiver",
    description: "Verifies `X-Hub-Signature-256` over the raw body, dedupes by `X-GitHub-Delivery`, and applies the event.",
    auth: "webhook-signature",
    rateLimit: "webhooks",
    body: z.record(z.string(), z.unknown()),
    responses: json(WebhookResultSchema, "Processed, ignored, or a duplicate delivery"),
    errors: [503],
  },

  // Installations
  {
    method: "GET",
    path: "/api/installations",
    operationId: "listInstallations",
    tag: "installations",
    summary: "Installations through which the user can access repositories",
    description: "Counts include only repositories the user can access on GitHub.",
    auth: "session",
    rateLimit: "default",
    responses: json(InstallationListSchema),
  },

  // Repositories
  {
    method: "GET",
    path: "/api/repositories",
    operationId: "listRepositories",
    tag: "repositories",
    summary: "Repositories the user can access on GitHub",
    auth: "session",
    rateLimit: "default",
    query: ListRepositoriesQuerySchema,
    responses: json(RepositoryPageSchema),
  },
  {
    method: "GET",
    path: "/api/repositories/:id",
    operationId: "getRepository",
    tag: "repositories",
    summary: "One repository with index state, checks, issues, and task activity",
    auth: "session",
    permission: "READ",
    rateLimit: "default",
    params: id,
    responses: json(RepositoryDetailSchema),
    errors: [404],
  },
  {
    method: "PATCH",
    path: "/api/repositories/:id",
    operationId: "updateRepository",
    tag: "repositories",
    summary: "Enable or disable the agent",
    description: "Enabling also starts a background import of the repository's open issues (see `issueSync`).",
    auth: "session",
    permission: MIN_PERMISSION_TO_ENABLE,
    rateLimit: "default",
    params: id,
    body: UpdateRepositoryRequestSchema,
    responses: json(RepositorySummarySchema),
    errors: [403, 404, 409],
  },
  {
    method: "GET",
    path: "/api/repositories/:id/issues",
    operationId: "listRepositoryIssues",
    tag: "repositories",
    summary: "Open issues imported from GitHub",
    auth: "session",
    permission: "READ",
    rateLimit: "default",
    params: id,
    query: ListIssuesQuerySchema,
    responses: json(IssuePageSchema),
    errors: [404],
  },
  {
    method: "POST",
    path: "/api/repositories/:id/issues/sync",
    operationId: "syncRepositoryIssues",
    tag: "repositories",
    summary: "Re-import open issues from GitHub in the background",
    description: "Returns at once with `issueSync.status` PENDING (or RUNNING when an import is already under way).",
    auth: "session",
    permission: MIN_PERMISSION_TO_ENABLE,
    rateLimit: "task-actions",
    params: id,
    responses: json(RepositorySummarySchema, "Import requested", 202),
    errors: [403, 404, 409],
  },
  {
    method: "GET",
    path: "/api/repositories/:id/checks",
    operationId: "getRepositoryChecks",
    tag: "repositories",
    summary: "The saved and suggested check configuration",
    auth: "session",
    permission: "READ",
    rateLimit: "default",
    params: id,
    responses: json(RepositoryChecksResponseSchema),
    errors: [404],
  },
  {
    method: "PUT",
    path: "/api/repositories/:id/checks",
    operationId: "setRepositoryChecks",
    tag: "repositories",
    summary: "Save the install step and checks run in the sandbox",
    auth: "session",
    permission: MIN_PERMISSION_TO_CONFIGURE_CHECKS,
    rateLimit: "default",
    params: id,
    body: RepositoryChecksSchema,
    responses: json(RepositoryChecksResponseSchema),
    errors: [403, 404],
  },

  // Tasks
  {
    method: "POST",
    path: "/api/tasks",
    operationId: "createTask",
    tag: "tasks",
    summary: "Create a task from an issue or a description",
    auth: "session",
    permission: MIN_PERMISSION_TO_ENABLE,
    rateLimit: "task-create",
    body: CreateTaskRequestSchema,
    responses: json(TaskDetailSchema, "Created", 201),
    errors: [403, 404, 409, 503],
  },
  {
    method: "GET",
    path: "/api/tasks",
    operationId: "listTasks",
    tag: "tasks",
    summary: "Tasks on repositories the user can access",
    auth: "session",
    rateLimit: "default",
    query: ListTasksQuerySchema,
    responses: json(TaskPageSchema),
  },
  {
    method: "GET",
    path: "/api/tasks/:id",
    operationId: "getTask",
    tag: "tasks",
    summary: "Task detail: plans, patches, checks, PR, runs, usage, events",
    auth: "session",
    permission: "READ",
    rateLimit: "default",
    params: id,
    responses: json(TaskDetailSchema),
    errors: [404],
  },
  {
    method: "GET",
    path: "/api/tasks/:id/runs",
    operationId: "listTaskRuns",
    tag: "tasks",
    summary: "The task's model calls, oldest attempt first",
    auth: "session",
    permission: "READ",
    rateLimit: "default",
    params: id,
    responses: json(AgentRunListSchema),
    errors: [404],
  },
  {
    method: "GET",
    path: "/api/tasks/:id/patches/:version",
    operationId: "getTaskPatch",
    tag: "tasks",
    summary: "One patch attempt with its diff",
    auth: "session",
    permission: "READ",
    rateLimit: "default",
    params: patchVersion,
    responses: json(PatchDetailSchema),
    errors: [404],
  },
  {
    method: "POST",
    path: "/api/tasks/:id/cancel",
    operationId: "cancelTask",
    tag: "tasks",
    summary: "Cancel an active task",
    auth: "session",
    permission: MIN_PERMISSION_TO_ENABLE,
    rateLimit: "default",
    params: id,
    responses: json(TaskDetailSchema),
    errors: [403, 404, 409],
  },
  {
    method: "POST",
    path: "/api/tasks/:id/plan/approve",
    operationId: "approvePlan",
    tag: "tasks",
    summary: "Approve the plan under review (human gate)",
    auth: "session",
    permission: MIN_PERMISSION_TO_ENABLE,
    rateLimit: "task-actions",
    params: id,
    body: ApprovePlanRequestSchema,
    responses: json(TaskDetailSchema),
    errors: [403, 404, 409, 503],
  },
  {
    method: "POST",
    path: "/api/tasks/:id/plan/request-changes",
    operationId: "requestPlanChanges",
    tag: "tasks",
    summary: "Send the plan back with feedback",
    auth: "session",
    permission: MIN_PERMISSION_TO_ENABLE,
    rateLimit: "task-actions",
    params: id,
    body: RequestPlanChangesRequestSchema,
    responses: json(TaskDetailSchema),
    errors: [403, 404, 409, 503],
  },
  {
    method: "POST",
    path: "/api/tasks/:id/pull-request",
    operationId: "openPullRequest",
    tag: "tasks",
    summary: "Push the verified patch and open a draft PR (human gate)",
    auth: "session",
    permission: MIN_PERMISSION_TO_ENABLE,
    rateLimit: "task-actions",
    params: id,
    body: OpenPullRequestRequestSchema,
    responses: json(TaskDetailSchema),
    errors: [403, 404, 409, 503],
  },

  // Dashboard, usage, audit, settings
  {
    method: "GET",
    path: "/api/dashboard",
    operationId: "getDashboard",
    tag: "dashboard",
    summary: "Counts, review queue, recent tasks, PRs, activity, and usage",
    auth: "session",
    rateLimit: "default",
    responses: json(DashboardResponseSchema),
  },
  {
    method: "GET",
    path: "/api/usage",
    operationId: "getUsage",
    tag: "dashboard",
    summary: "The user's own model usage",
    auth: "session",
    rateLimit: "default",
    query: UsageQuerySchema,
    responses: json(UsageReportSchema),
  },
  {
    method: "GET",
    path: "/api/audit-logs",
    operationId: "listAuditLogs",
    tag: "audit",
    summary: "Audit entries the user performed or that concern repositories they administer",
    auth: "session",
    rateLimit: "default",
    query: ListAuditLogsQuerySchema,
    responses: json(AuditLogPageSchema),
  },
  {
    method: "GET",
    path: "/api/me/settings",
    operationId: "getUserSettings",
    tag: "settings",
    summary: "The user's preferences (defaults until first saved)",
    auth: "session",
    rateLimit: "default",
    responses: json(UserSettingsSchema),
  },
  {
    method: "PATCH",
    path: "/api/me/settings",
    operationId: "updateUserSettings",
    tag: "settings",
    summary: "Change the user's preferences",
    auth: "session",
    rateLimit: "default",
    body: UpdateUserSettingsRequestSchema,
    responses: json(UserSettingsSchema),
  },
];

/** Component names for the schemas routes use; every route body and response schema must have one. */
export const NAMED_SCHEMAS: Record<string, z.ZodType> = {
  AgentRunList: AgentRunListSchema,
  ApprovePlanRequest: ApprovePlanRequestSchema,
  AuditLogPage: AuditLogPageSchema,
  CreateTaskRequest: CreateTaskRequestSchema,
  CurrentUser: CurrentUserSchema,
  DashboardResponse: DashboardResponseSchema,
  HealthResponse: HealthResponseSchema,
  InstallationList: InstallationListSchema,
  IssuePage: IssuePageSchema,
  OpenApiDocument: OpenApiDocumentSchema,
  OpenPullRequestRequest: OpenPullRequestRequestSchema,
  PatchDetail: PatchDetailSchema,
  RepositoryChecks: RepositoryChecksSchema,
  RepositoryChecksResponse: RepositoryChecksResponseSchema,
  RepositoryDetail: RepositoryDetailSchema,
  RepositoryPage: RepositoryPageSchema,
  RepositorySummary: RepositorySummarySchema,
  RequestPlanChangesRequest: RequestPlanChangesRequestSchema,
  TaskDetail: TaskDetailSchema,
  TaskPage: TaskPageSchema,
  UpdateRepositoryRequest: UpdateRepositoryRequestSchema,
  UpdateUserSettingsRequest: UpdateUserSettingsRequestSchema,
  UsageReport: UsageReportSchema,
  UserSettings: UserSettingsSchema,
  WebhookPayload: API_ROUTES.find((r) => r.operationId === "receiveGithubWebhook")!.body!,
  WebhookResult: WebhookResultSchema,
};

/** Response building blocks given their own component, so the document refers to them instead of repeating them. */
export const SHARED_SCHEMAS: Record<string, z.ZodType> = {
  ActivityEntry: ActivityEntrySchema,
  AgentRunSummary: AgentRunSummarySchema,
  AuditLogEntry: AuditLogEntrySchema,
  ContextPackage: ContextPackageSchema,
  InstallationSummary: InstallationSummarySchema,
  IssueSummary: IssueSummarySchema,
  IssueSyncState: IssueSyncStateSchema,
  PatchSummary: PatchSummarySchema,
  PlanSummary: PlanSummarySchema,
  PullRequestSummary: PullRequestSummarySchema,
  RecentPullRequest: RecentPullRequestSchema,
  TaskEventSummary: TaskEventSummarySchema,
  TaskListItem: TaskListItemSchema,
  TestRunSummary: TestRunSummarySchema,
  UsageTotalsByKey: UsageTotalsByKeySchema,
};
