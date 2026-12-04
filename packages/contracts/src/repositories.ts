import { z } from "zod";
import { CursorSchema, IsoDateTimeSchema, SortOrderSchema, pageLimitSchema, pageSchema } from "./pagination";

/** Mirrors the RepositoryPermission enum in prisma/schema.prisma, lowest to highest. */
export const REPOSITORY_PERMISSIONS = ["READ", "TRIAGE", "WRITE", "MAINTAIN", "ADMIN"] as const;
export type RepositoryPermission = (typeof REPOSITORY_PERMISSIONS)[number];
export const RepositoryPermissionSchema = z.enum(REPOSITORY_PERMISSIONS);

export function hasPermission(actual: RepositoryPermission, required: RepositoryPermission): boolean {
  return REPOSITORY_PERMISSIONS.indexOf(actual) >= REPOSITORY_PERMISSIONS.indexOf(required);
}

/** Minimum permission a user needs on GitHub to enable the agent or run tasks on a repository. */
export const MIN_PERMISSION_TO_ENABLE: RepositoryPermission = "WRITE";

/** Mirrors InstallationStatus in the Prisma schema. */
export const INSTALLATION_STATUSES = ["ACTIVE", "SUSPENDED", "DELETED"] as const;
export const InstallationStatusSchema = z.enum(INSTALLATION_STATUSES);

/**
 * Mirrors IssueSyncStatus in the Prisma schema: the state of importing a
 * repository's open issues from GitHub (the backfill run when it is enabled).
 */
export const ISSUE_SYNC_STATUSES = ["PENDING", "RUNNING", "SUCCEEDED", "FAILED"] as const;
export type IssueSyncStatus = (typeof ISSUE_SYNC_STATUSES)[number];

export const IssueSyncStateSchema = z.object({
  /** Null until the repository is first enabled. */
  status: z.enum(ISSUE_SYNC_STATUSES).nullable(),
  /** When the last successful import finished. */
  syncedAt: IsoDateTimeSchema.nullable(),
  /** Open issues imported by the last successful run. */
  importedCount: z.number().int().nonnegative().nullable(),
  /** Why the last run failed (no response bodies or credentials), while status is FAILED. */
  error: z.string().nullable(),
});

export type IssueSyncState = z.infer<typeof IssueSyncStateSchema>;

export const RepositorySummarySchema = z.object({
  id: z.uuid(),
  owner: z.string(),
  name: z.string(),
  fullName: z.string(),
  defaultBranch: z.string(),
  isPrivate: z.boolean(),
  enabled: z.boolean(),
  permission: RepositoryPermissionSchema,
  installationStatus: InstallationStatusSchema,
  issueSync: IssueSyncStateSchema,
});

export type RepositorySummary = z.infer<typeof RepositorySummarySchema>;

export const REPOSITORY_SORT_FIELDS = ["fullName"] as const;

/** Query string of GET /repositories. `fullName` orders by owner, then name. */
export const ListRepositoriesQuerySchema = z
  .object({
    sort: z.enum(REPOSITORY_SORT_FIELDS).default("fullName"),
    order: SortOrderSchema.default("asc"),
    cursor: CursorSchema.optional(),
    limit: pageLimitSchema(50, 100),
  })
  .strict();

export type ListRepositoriesQuery = z.infer<typeof ListRepositoriesQuerySchema>;

export const RepositoryPageSchema = pageSchema(RepositorySummarySchema);
export type RepositoryPage = z.infer<typeof RepositoryPageSchema>;

/** An issue imported from GitHub (webhooks and the backfill). Its title and body are untrusted text. */
export const IssueSummarySchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  updatedAt: IsoDateTimeSchema,
});

export type IssueSummary = z.infer<typeof IssueSummarySchema>;

export const ISSUE_SORT_FIELDS = ["updatedAt", "number"] as const;

/** Query string of GET /repositories/:id/issues (open issues only). */
export const ListIssuesQuerySchema = z
  .object({
    sort: z.enum(ISSUE_SORT_FIELDS).default("updatedAt"),
    order: SortOrderSchema.default("desc"),
    cursor: CursorSchema.optional(),
    limit: pageLimitSchema(50, 100),
  })
  .strict();

export type ListIssuesQuery = z.infer<typeof ListIssuesQuerySchema>;

export const IssuePageSchema = pageSchema(IssueSummarySchema);
export type IssuePage = z.infer<typeof IssuePageSchema>;

export const UpdateRepositoryRequestSchema = z.object({ enabled: z.boolean() }).strict();
export type UpdateRepositoryRequest = z.infer<typeof UpdateRepositoryRequestSchema>;

export const CurrentUserSchema = z.object({
  id: z.uuid(),
  githubLogin: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});

export type CurrentUser = z.infer<typeof CurrentUserSchema>;
