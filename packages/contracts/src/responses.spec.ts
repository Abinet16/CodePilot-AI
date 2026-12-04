import { z } from "zod";
import { ListAuditLogsQuerySchema } from "./audit";
import { DashboardResponseSchema, TaskListItemSchema } from "./dashboard";
import { ListIssuesQuerySchema, ListRepositoriesQuerySchema, RepositorySummarySchema } from "./repositories";
import { UpdateUserSettingsRequestSchema, UserSettingsSchema } from "./settings";

const ID = "3f0b1d1e-9a43-4c1e-8f7d-0c5c2b8a9e11";
const AT = "2026-12-01T10:00:00.000Z";

describe("response schemas", () => {
  it("accept what the API serializes and reject malformed timestamps and ids", () => {
    const item = {
      id: ID,
      repositoryId: ID,
      repositoryFullName: "acme/app",
      issueId: null,
      title: "Fix pagination",
      status: "QUEUED",
      baseSha: null,
      branchName: null,
      failureReason: null,
      createdAt: AT,
      startedAt: null,
      completedAt: null,
      group: "active",
      updatedAt: AT,
      pullRequest: null,
      estimatedCostUsd: 0,
    };
    expect(TaskListItemSchema.parse(item)).toEqual(item);
    expect(TaskListItemSchema.safeParse({ ...item, createdAt: "yesterday" }).success).toBe(false);
    expect(TaskListItemSchema.safeParse({ ...item, id: "42" }).success).toBe(false);
    expect(TaskListItemSchema.safeParse({ ...item, status: "DONE" }).success).toBe(false);
  });

  it("requires every status group and pull request status in dashboard counts, and bounds its lists", () => {
    const dashboard = {
      counts: { review: 0, active: 0, done: 0, failed: 0, cancelled: 0 },
      needsReview: [],
      recent: [],
      pullRequests: { DRAFT: 0, OPEN: 0, CLOSED: 0, MERGED: 0 },
      recentPullRequests: [],
      recentActivity: [],
      repositories: { visible: 0, enabled: 0 },
      usage: { days: 30, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 },
    };
    expect(DashboardResponseSchema.safeParse(dashboard).success).toBe(true);
    expect(DashboardResponseSchema.safeParse({ ...dashboard, counts: { review: 0 } }).success).toBe(false);
    const entry = {
      id: ID,
      eventType: "status_changed",
      fromStatus: "QUEUED",
      toStatus: "ANALYZING",
      task: { id: ID, title: "t" },
      repository: { id: ID, fullName: "acme/app" },
      createdAt: AT,
    };
    expect(DashboardResponseSchema.safeParse({ ...dashboard, recentActivity: Array(16).fill(entry) }).success).toBe(false);
    expect(DashboardResponseSchema.safeParse({ ...dashboard, recentActivity: Array(15).fill(entry) }).success).toBe(true);
  });

  it("describes the issue sync state on every repository", () => {
    const repo = {
      id: ID,
      owner: "acme",
      name: "app",
      fullName: "acme/app",
      defaultBranch: "main",
      isPrivate: true,
      enabled: true,
      permission: "WRITE",
      installationStatus: "ACTIVE",
      issueSync: { status: "SUCCEEDED", syncedAt: AT, importedCount: 3, error: null },
    };
    expect(RepositorySummarySchema.safeParse(repo).success).toBe(true);
    expect(RepositorySummarySchema.safeParse({ ...repo, issueSync: undefined }).success).toBe(false);
  });

  it("converts to JSON Schema for the OpenAPI document", () => {
    const json = z.toJSONSchema(DashboardResponseSchema, { io: "output" }) as { required: string[] };
    expect(json.required).toEqual(expect.arrayContaining(["recentPullRequests", "recentActivity"]));
  });
});

describe("list query schemas", () => {
  it("default to the existing orders and bounded page sizes", () => {
    expect(ListRepositoriesQuerySchema.parse({})).toEqual({ sort: "fullName", order: "asc", limit: 50 });
    expect(ListIssuesQuerySchema.parse({})).toEqual({ sort: "updatedAt", order: "desc", limit: 50 });
    expect(ListAuditLogsQuerySchema.parse({ limit: "5" })).toEqual({ limit: 5 });
  });

  it("reject unknown sorts, oversized pages, and unknown parameters", () => {
    for (const [schema, query] of [
      [ListRepositoriesQuerySchema, { sort: "stars" }],
      [ListRepositoriesQuerySchema, { limit: "101" }],
      [ListIssuesQuerySchema, { sort: "title" }],
      [ListIssuesQuerySchema, { state: "CLOSED" }],
      [ListAuditLogsQuerySchema, { limit: "0" }],
      [ListAuditLogsQuerySchema, { userId: ID }],
    ] as const) {
      expect((schema as z.ZodType).safeParse(query).success).toBe(false);
    }
  });
});

describe("user settings", () => {
  it("accepts a known theme and nothing else", () => {
    expect(UpdateUserSettingsRequestSchema.parse({ theme: "DARK" })).toEqual({ theme: "DARK" });
    expect(UpdateUserSettingsRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateUserSettingsRequestSchema.safeParse({ theme: "blue" }).success).toBe(false);
    // Human gates are not settings: unknown fields such as these are refused.
    expect(UpdateUserSettingsRequestSchema.safeParse({ theme: "DARK", requirePlanApproval: false }).success).toBe(false);
    expect(UpdateUserSettingsRequestSchema.safeParse({ autoOpenPullRequests: true }).success).toBe(false);
    expect(UserSettingsSchema.safeParse({ theme: "SYSTEM", updatedAt: null }).success).toBe(true);
  });
});
