import { Injectable } from "@nestjs/common";
import type { AuditLogEntry, AuditLogPage, ListAuditLogsQuery } from "@codepilot/contracts";
import { MIN_PERMISSION_TO_VIEW_AUDIT, REPOSITORY_PERMISSIONS, hasPermission } from "@codepilot/contracts";
import type { Prisma } from "@prisma/client";
import { decodeCursor, encodeCursor, keysetAfter } from "../common/cursor";
import { PrismaService } from "../prisma/prisma.service";
import { redact } from "./redact";

/** GitHub permissions that may read a repository's audit entries. */
const AUDIT_PERMISSIONS = REPOSITORY_PERMISSIONS.filter((p) => hasPermission(p, MIN_PERMISSION_TO_VIEW_AUDIT));

/**
 * Audit entries a user may read: the ones they performed, and every entry
 * about a repository on which GitHub gives them at least
 * MIN_PERMISSION_TO_VIEW_AUDIT (ADMIN). Entries recorded from webhooks with
 * no repository (installation events) are not shown to anyone here.
 */
export function visibleAuditLogs(userId: string): Prisma.AuditLogWhereInput {
  return {
    OR: [{ userId }, { repository: { removedAt: null, access: { some: { userId, permission: { in: [...AUDIT_PERMISSIONS] } } } } }],
  };
}

@Injectable()
export class AuditLogsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Newest first, with the entry id as the tie-breaker. */
  async page(userId: string, query: ListAuditLogsQuery): Promise<AuditLogPage> {
    const cursor = query.cursor ? decodeCursor(query.cursor, "createdAt", "desc", ["date"]) : null;
    const rows = await this.prisma.auditLog.findMany({
      where: {
        AND: [
          visibleAuditLogs(userId),
          query.repositoryId ? { repositoryId: query.repositoryId } : {},
          cursor
            ? keysetAfter<Prisma.AuditLogWhereInput>(
                [
                  { where: (f) => ({ createdAt: f }), value: cursor.keys[0]! },
                  { where: (f) => ({ id: f }), value: cursor.id },
                ],
                "desc",
              )
            : {},
        ],
      },
      include: { user: { select: { id: true, githubLogin: true } }, repository: { select: { id: true, owner: true, name: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(
        (row): AuditLogEntry => ({
          id: row.id,
          action: row.action,
          actor: row.user ? { id: row.user.id, githubLogin: row.user.githubLogin } : null,
          taskId: row.taskId,
          repository: row.repository ? { id: row.repository.id, fullName: `${row.repository.owner}/${row.repository.name}` } : null,
          // Stored redacted; redacted again on the way out in case an older row predates a rule.
          metadata: redactMetadata(row.metadata),
          createdAt: row.createdAt.toISOString(),
        }),
      ),
      nextCursor: rows.length > query.limit && last ? encodeCursor("createdAt", "desc", [last.createdAt], last.id) : null,
    };
  }
}

function redactMetadata(metadata: Prisma.JsonValue): Record<string, unknown> {
  const value = redact(metadata);
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
