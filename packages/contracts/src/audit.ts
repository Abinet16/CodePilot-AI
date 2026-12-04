import { z } from "zod";
import { CursorSchema, IsoDateTimeSchema, pageLimitSchema, pageSchema } from "./pagination";
import type { RepositoryPermission } from "./repositories";

/**
 * A user sees the audit entries they performed, plus every entry about a
 * repository on which they hold this permission on GitHub. ADMIN mirrors
 * GitHub, where only repository admins see a repository's audit history.
 */
export const MIN_PERMISSION_TO_VIEW_AUDIT: RepositoryPermission = "ADMIN";

/** Query string of GET /audit-logs, newest first. */
export const ListAuditLogsQuerySchema = z
  .object({
    /** Only entries about this repository. */
    repositoryId: z.string().uuid().optional(),
    cursor: CursorSchema.optional(),
    limit: pageLimitSchema(50, 100),
  })
  .strict();

export type ListAuditLogsQuery = z.infer<typeof ListAuditLogsQuerySchema>;

export const AuditLogEntrySchema = z.object({
  id: z.uuid(),
  /** What happened, e.g. "plan.approved" or "repository.enabled". */
  action: z.string(),
  /** Who did it; null for entries recorded from GitHub webhooks. */
  actor: z.object({ id: z.uuid(), githubLogin: z.string() }).nullable(),
  taskId: z.uuid().nullable(),
  repository: z.object({ id: z.uuid(), fullName: z.string() }).nullable(),
  /** Redacted when written and again when read: sensitive keys and token-shaped values are masked. */
  metadata: z.record(z.string(), z.unknown()),
  createdAt: IsoDateTimeSchema,
});

export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

export const AuditLogPageSchema = pageSchema(AuditLogEntrySchema);
export type AuditLogPage = z.infer<typeof AuditLogPageSchema>;
