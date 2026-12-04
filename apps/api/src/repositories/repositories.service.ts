import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type {
  IssuePage,
  IssueSyncState,
  ListIssuesQuery,
  ListRepositoriesQuery,
  RepositoryChecks,
  RepositoryChecksResponse,
  RepositoryDetail,
  RepositoryPage,
} from "@codepilot/contracts";
import {
  MIN_PERMISSION_TO_CONFIGURE_CHECKS,
  MIN_PERMISSION_TO_ENABLE,
  ProjectProfileSchema,
  RepositoryChecksSchema,
  RepositorySummary,
  hasPermission,
} from "@codepilot/contracts";
import { CommandPolicyError, describeCommand, suggestChecks, validateRepositoryChecks } from "@codepilot/agent-core";
import { Prisma } from "@prisma/client";
import type { GithubInstallation, Repository, RepositoryAccess } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { decodeCursor, encodeCursor, keysetAfter } from "../common/cursor";
import { IssueSyncService } from "../github/issue-sync.service";
import { PrismaService } from "../prisma/prisma.service";
import { TaskLister } from "../tasks/task-lister";

type AccessRow = RepositoryAccess & { repository: Repository & { installation: GithubInstallation } };

function issueSyncOf(repository: Repository): IssueSyncState {
  return {
    status: repository.issuesSyncStatus,
    syncedAt: repository.issuesSyncedAt?.toISOString() ?? null,
    importedCount: repository.issuesSyncImported,
    error: repository.issuesSyncStatus === "FAILED" ? repository.issuesSyncError : null,
  };
}

/** Issue list order: the column behind each sort field. */
const ISSUE_SORT_COLUMNS = { updatedAt: "updatedAt", number: "githubIssueNumber" } as const;

function toSummary({ permission, repository }: AccessRow): RepositorySummary {
  return {
    id: repository.id,
    owner: repository.owner,
    name: repository.name,
    fullName: `${repository.owner}/${repository.name}`,
    defaultBranch: repository.defaultBranch,
    isPrivate: repository.isPrivate,
    enabled: repository.enabled,
    permission,
    installationStatus: repository.installation.status,
    issueSync: issueSyncOf(repository),
  };
}

/**
 * Every query is scoped through repository_access for the calling user, so a
 * repository the user cannot reach on GitHub is indistinguishable from one
 * that does not exist.
 */
@Injectable()
export class RepositoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lister: TaskLister,
    private readonly issueSync: IssueSyncService,
  ) {}

  /** Repositories the user can access, by owner then name, with the repository id as the tie-breaker. */
  async listForUser(userId: string, query: ListRepositoriesQuery): Promise<RepositoryPage> {
    const cursor = query.cursor ? decodeCursor(query.cursor, query.sort, query.order, ["string", "string"]) : null;
    const rows = await this.prisma.repositoryAccess.findMany({
      where: {
        AND: [
          { userId, repository: { removedAt: null } },
          cursor
            ? keysetAfter<Prisma.RepositoryAccessWhereInput>(
                [
                  { where: (f) => ({ repository: { owner: f } }), value: cursor.keys[0]! },
                  { where: (f) => ({ repository: { name: f } }), value: cursor.keys[1]! },
                  { where: (f) => ({ repositoryId: f }), value: cursor.id },
                ],
                query.order,
              )
            : {},
        ],
      },
      include: { repository: { include: { installation: true } } },
      orderBy: [{ repository: { owner: query.order } }, { repository: { name: query.order } }, { repositoryId: query.order }],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toSummary),
      nextCursor:
        rows.length > query.limit && last ? encodeCursor(query.sort, query.order, [last.repository.owner, last.repository.name], last.repositoryId) : null,
    };
  }

  /** One repository with what its page needs: index state, checks, issues, and task activity. */
  async getDetail(userId: string, repositoryId: string): Promise<RepositoryDetail> {
    const access = await this.prisma.repositoryAccess.findUnique({
      where: { userId_repositoryId: { userId, repositoryId } },
      include: { repository: { include: { installation: true } } },
    });
    if (!access || access.repository.removedAt) throw new NotFoundException("Repository not found");

    const [snapshot, settings, openIssues, taskCounts, recentTasks] = await Promise.all([
      this.prisma.repositorySnapshot.findFirst({ where: { repositoryId }, orderBy: { indexedAt: "desc" } }),
      this.prisma.repositorySettings.findUnique({ where: { repositoryId }, select: { checks: true } }),
      this.prisma.issue.count({ where: { repositoryId, state: "OPEN" } }),
      this.lister.counts(userId, { repositoryId }),
      this.lister.items(userId, { repositoryId }, { createdAt: "desc" }, 5),
    ]);
    const profile = snapshot ? ProjectProfileSchema.safeParse(snapshot.profile) : null;
    const stats = snapshot?.stats as { indexedFiles?: unknown } | undefined;

    return {
      ...toSummary(access),
      latestSnapshot:
        snapshot && profile?.success
          ? {
              commitSha: snapshot.commitSha,
              indexedAt: snapshot.indexedAt.toISOString(),
              primaryLanguage: profile.data.primaryLanguage,
              packageManager: profile.data.packageManager,
              testFrameworks: profile.data.testFrameworks,
              indexedFiles: typeof stats?.indexedFiles === "number" ? stats.indexedFiles : 0,
            }
          : null,
      checksConfigured: Array.isArray(settings?.checks) && settings.checks.length > 0,
      openIssues,
      taskCounts,
      recentTasks,
    };
  }

  /** Open issues of a visible repository, one page at a time, with the issue id as the tie-breaker. */
  async listOpenIssues(userId: string, repositoryId: string, query: ListIssuesQuery): Promise<IssuePage> {
    await this.visible(userId, repositoryId);
    const column = ISSUE_SORT_COLUMNS[query.sort];
    const cursor = query.cursor ? decodeCursor(query.cursor, query.sort, query.order, [query.sort === "number" ? "int" : "date"]) : null;
    const issues = await this.prisma.issue.findMany({
      where: {
        AND: [
          { repositoryId, state: "OPEN" },
          cursor
            ? keysetAfter<Prisma.IssueWhereInput>(
                [
                  { where: (f) => ({ [column]: f }), value: cursor.keys[0]! },
                  { where: (f) => ({ id: f }), value: cursor.id },
                ],
                query.order,
              )
            : {},
        ],
      },
      orderBy: [{ [column]: query.order }, { id: query.order }],
      take: query.limit + 1,
    });
    const page = issues.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((i) => ({ id: i.id, number: i.githubIssueNumber, title: i.title, state: i.state, updatedAt: i.updatedAt.toISOString() })),
      nextCursor: issues.length > query.limit && last ? encodeCursor(query.sort, query.order, [last[column]], last.id) : null,
    };
  }

  /**
   * Re-imports the repository's open issues from GitHub in the background
   * (the same import that runs when it is enabled). WRITE or higher, like
   * enabling; returns at once with the import PENDING or already RUNNING.
   */
  async requestIssueSync(userId: string, repositoryId: string): Promise<RepositorySummary> {
    const access = await this.prisma.repositoryAccess.findUnique({
      where: { userId_repositoryId: { userId, repositoryId } },
      include: { repository: { include: { installation: true } } },
    });
    if (!access || access.repository.removedAt) throw new NotFoundException("Repository not found");
    if (!hasPermission(access.permission, MIN_PERMISSION_TO_ENABLE)) {
      throw new ForbiddenException(`Requires ${MIN_PERMISSION_TO_ENABLE} permission on GitHub`);
    }
    if (!access.repository.enabled) throw new ConflictException("The agent is not enabled for this repository");
    if (access.repository.installation.status !== "ACTIVE") {
      throw new ConflictException("The GitHub App installation for this repository is not active");
    }
    await this.audit.record({ userId, repositoryId, action: "repository.issues_sync_requested", metadata: { repositoryId } });
    await this.issueSync.request(repositoryId);
    return this.summary(userId, repositoryId);
  }

  /** The saved check configuration, plus a suggestion from the latest indexed commit. */
  async getChecks(userId: string, repositoryId: string): Promise<RepositoryChecksResponse> {
    const access = await this.visible(userId, repositoryId);
    const [settings, snapshot] = await Promise.all([
      this.prisma.repositorySettings.findUnique({ where: { repositoryId }, include: { updatedBy: { select: { githubLogin: true } } } }),
      this.prisma.repositorySnapshot.findFirst({ where: { repositoryId }, orderBy: { indexedAt: "desc" }, select: { profile: true } }),
    ]);
    const stored = settings ? RepositoryChecksSchema.safeParse({ install: settings.installCommand ?? null, checks: settings.checks }) : null;
    const profile = snapshot ? ProjectProfileSchema.safeParse(snapshot.profile) : null;
    return {
      configured: stored?.success ? stored.data : null,
      suggested: profile?.success ? suggestChecks(profile.data) : null,
      updatedBy: settings?.updatedBy?.githubLogin ?? null,
      updatedAt: settings?.updatedAt?.toISOString() ?? null,
      canEdit: hasPermission(access.permission, MIN_PERMISSION_TO_CONFIGURE_CHECKS),
    };
  }

  /** Saves what the sandbox runs for this repository. Maintainers only, validated by the command policy, audited. */
  async setChecks(userId: string, repositoryId: string, checks: RepositoryChecks): Promise<RepositoryChecksResponse> {
    const access = await this.visible(userId, repositoryId);
    if (!hasPermission(access.permission, MIN_PERMISSION_TO_CONFIGURE_CHECKS)) {
      throw new ForbiddenException(`Requires ${MIN_PERMISSION_TO_CONFIGURE_CHECKS} permission on GitHub`);
    }
    try {
      validateRepositoryChecks(checks);
    } catch (err) {
      if (err instanceof CommandPolicyError) throw new BadRequestException(err.message);
      throw err;
    }

    const data = {
      installCommand: checks.install ?? Prisma.DbNull,
      checks: checks.checks as unknown as Prisma.InputJsonArray,
      updatedById: userId,
      updatedAt: new Date(),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.repositorySettings.upsert({ where: { repositoryId }, create: { repositoryId, ...data }, update: data });
      await this.audit.record(
        {
          userId,
          repositoryId,
          action: "repository.checks_updated",
          metadata: {
            repositoryId,
            install: checks.install ? describeCommand(checks.install) : null,
            checks: checks.checks.map((c) => `${c.id}: ${describeCommand(c)}`),
          },
        },
        tx,
      );
    });
    return this.getChecks(userId, repositoryId);
  }

  async setEnabled(userId: string, repositoryId: string, enabled: boolean): Promise<RepositorySummary> {
    const access = await this.prisma.repositoryAccess.findUnique({
      where: { userId_repositoryId: { userId, repositoryId } },
      include: { repository: { include: { installation: true } } },
    });
    if (!access || access.repository.removedAt) throw new NotFoundException("Repository not found");
    if (!hasPermission(access.permission, MIN_PERMISSION_TO_ENABLE)) {
      throw new ForbiddenException(`Requires ${MIN_PERMISSION_TO_ENABLE} permission on GitHub`);
    }
    if (enabled && access.repository.installation.status !== "ACTIVE") {
      throw new ConflictException("The GitHub App installation for this repository is not active");
    }

    const repository = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.repository.update({ where: { id: repositoryId }, data: { enabled } });
      await this.audit.record(
        {
          userId,
          repositoryId,
          action: enabled ? "repository.enabled" : "repository.disabled",
          metadata: { repositoryId, fullName: `${updated.owner}/${updated.name}` },
        },
        tx,
      );
      return updated;
    });
    if (!enabled) return toSummary({ ...access, repository: { ...repository, installation: access.repository.installation } });
    // Import open issues without holding up the response; the summary shows the import as pending.
    await this.issueSync.request(repositoryId);
    return this.summary(userId, repositoryId);
  }

  private async summary(userId: string, repositoryId: string): Promise<RepositorySummary> {
    const access = await this.prisma.repositoryAccess.findUniqueOrThrow({
      where: { userId_repositoryId: { userId, repositoryId } },
      include: { repository: { include: { installation: true } } },
    });
    return toSummary(access);
  }

  private async visible(userId: string, repositoryId: string) {
    const access = await this.prisma.repositoryAccess.findUnique({ where: { userId_repositoryId: { userId, repositoryId } }, include: { repository: true } });
    if (!access || access.repository.removedAt) throw new NotFoundException("Repository not found");
    return access;
  }
}
