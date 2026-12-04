import { Inject, Injectable, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import type { Logger } from "@codepilot/observability";
import type { Prisma } from "@prisma/client";
import { apiLogger } from "../common/logging";
import { API_CONFIG, ApiConfig } from "../config";
import { PrismaService } from "../prisma/prisma.service";
import { GITHUB_API, GitHubApi, GitHubApiError } from "./github.client";
import { githubTimestamp, upsertIssues } from "./issue-upsert";

/** A RUNNING import older than this is considered interrupted (crash, restart) and may be claimed again. */
export const ISSUE_SYNC_LEASE_MS = 10 * 60_000;
/** Automatic retries after failures; after that only a person can retry (POST .../issues/sync). */
export const ISSUE_SYNC_MAX_ATTEMPTS = 5;
/** First retry delay; each later failure waits four times longer. */
const RETRY_BASE_MS = 60_000;
/** Repositories imported per sweep, one after another, so a sweep never floods GitHub. */
const SWEEP_BATCH = 10;

export type IssueSyncOutcome = "succeeded" | "failed" | "skipped";

/**
 * Imports a repository's open issues from GitHub when it is enabled, outside
 * the request that enabled it. The repository row is the job: its
 * issues_sync_* columns record whether an import is pending, running, done,
 * or failed, and a run is claimed with compare-and-set, so API replicas never
 * import the same repository at once and a crash mid-run is retried once the
 * lease expires. A periodic sweep picks up pending, failed-and-due, and
 * interrupted imports.
 *
 * Issues are written with the same upsert as the issues webhook, so the two
 * can race safely: whichever carries GitHub's newer updated_at wins. An import
 * only writes issues; it never grants anyone access to anything.
 */
@Injectable()
export class IssueSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log: Logger = apiLogger();
  private readonly inFlight = new Set<Promise<unknown>>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(GITHUB_API) private readonly github: GitHubApi,
    private readonly prisma: PrismaService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.config.ISSUE_SYNC_SWEEP_SECONDS;
    if (seconds <= 0) return;
    this.timer = setInterval(() => this.track(this.sweep()), seconds * 1000);
    this.timer.unref();
    // Resume what a previous process left pending.
    this.track(this.sweep());
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await Promise.allSettled([...this.inFlight]);
  }

  /**
   * Marks an import as pending (resetting automatic retries) and starts it in
   * the background. A run that is still within its lease is left alone: it
   * will import the same open issues.
   */
  async request(repositoryId: string, now = new Date()): Promise<void> {
    await this.prisma.repository.updateMany({
      where: { id: repositoryId, OR: [{ issuesSyncStatus: null }, { issuesSyncStatus: { not: "RUNNING" } }, { issuesSyncStartedAt: { lt: leaseCutoff(now) } }] },
      data: { issuesSyncStatus: "PENDING", issuesSyncAttempts: 0, issuesSyncRetryAt: null },
    });
    this.track(this.run(repositoryId));
  }

  /** Runs every import that is due now. Exposed for tests and the periodic sweep. */
  async sweep(now = new Date()): Promise<IssueSyncOutcome[]> {
    const due = await this.prisma.repository.findMany({
      where: {
        ...eligible,
        OR: [
          { issuesSyncStatus: "PENDING" },
          { issuesSyncStatus: "FAILED", issuesSyncRetryAt: { lte: now } },
          { issuesSyncStatus: "RUNNING", issuesSyncStartedAt: { lt: leaseCutoff(now) } },
        ],
      },
      select: { id: true },
      orderBy: { issuesSyncStartedAt: { sort: "asc", nulls: "first" } },
      take: SWEEP_BATCH,
    });
    const outcomes: IssueSyncOutcome[] = [];
    for (const { id } of due) outcomes.push(await this.run(id, now));
    return outcomes;
  }

  /** Claims and runs one import. "skipped" when it is not due, already running, or the repository is not eligible. */
  async run(repositoryId: string, now = new Date()): Promise<IssueSyncOutcome> {
    const startedAt = now;
    const { count } = await this.prisma.repository.updateMany({
      where: {
        id: repositoryId,
        ...eligible,
        OR: [
          { issuesSyncStatus: "PENDING" },
          { issuesSyncStatus: "FAILED", issuesSyncRetryAt: { lte: now } },
          { issuesSyncStatus: "RUNNING", issuesSyncStartedAt: { lt: leaseCutoff(now) } },
        ],
      },
      data: { issuesSyncStatus: "RUNNING", issuesSyncStartedAt: startedAt },
    });
    if (count !== 1) return "skipped";

    const repository = await this.prisma.repository.findUniqueOrThrow({ where: { id: repositoryId }, include: { installation: true } });
    try {
      const listing = await this.github.listOpenIssues(repository.installation.installationId, repository.owner, repository.name, this.config.ISSUE_SYNC_MAX_ISSUES);
      await upsertIssues(
        this.prisma,
        repositoryId,
        listing.issues.map((issue) => ({
          number: issue.number,
          title: issue.title,
          body: issue.body,
          state: issue.state === "open" ? "OPEN" : "CLOSED",
          githubUpdatedAt: githubTimestamp(issue.updated_at),
        })),
      );
      await this.finish(repositoryId, startedAt, {
        issuesSyncStatus: "SUCCEEDED",
        issuesSyncedAt: new Date(),
        issuesSyncAttempts: 0,
        issuesSyncRetryAt: null,
        issuesSyncError: null,
        issuesSyncImported: listing.issues.length,
      });
      this.log.info({ repositoryId, imported: listing.issues.length, truncated: listing.truncated }, "imported open issues from GitHub");
      return "succeeded";
    } catch (err) {
      const attempts = repository.issuesSyncAttempts + 1;
      const retryAt = attempts >= ISSUE_SYNC_MAX_ATTEMPTS ? null : new Date(Date.now() + retryDelayMs(err, attempts));
      await this.finish(repositoryId, startedAt, {
        issuesSyncStatus: "FAILED",
        issuesSyncAttempts: attempts,
        issuesSyncRetryAt: retryAt,
        issuesSyncError: describeSyncError(err),
      });
      this.log.warn({ err, repositoryId, attempts, retryAt }, "importing open issues from GitHub failed");
      return "failed";
    }
  }

  /** Records the result only if this run still owns the claim (a newer claim after the lease wins). */
  private async finish(repositoryId: string, startedAt: Date, data: Prisma.RepositoryUpdateManyMutationInput): Promise<void> {
    await this.prisma.repository.updateMany({ where: { id: repositoryId, issuesSyncStatus: "RUNNING", issuesSyncStartedAt: startedAt }, data });
  }

  private track(promise: Promise<unknown>): void {
    const tracked = promise.catch((err: unknown) => this.log.error({ err }, "issue import crashed"));
    this.inFlight.add(tracked);
    void tracked.finally(() => this.inFlight.delete(tracked));
  }
}

/** Only enabled, installed repositories under an active installation are imported. */
const eligible = { enabled: true, removedAt: null, installation: { status: "ACTIVE" } } satisfies Prisma.RepositoryWhereInput;

function leaseCutoff(now: Date): Date {
  return new Date(now.getTime() - ISSUE_SYNC_LEASE_MS);
}

/** GitHub's own wait for rate limits, otherwise exponential backoff: 1, 4, 16, 64 minutes. */
export function retryDelayMs(err: unknown, attempts: number): number {
  if (err instanceof GitHubApiError && err.retryAfterSeconds !== null) return Math.max(err.retryAfterSeconds * 1000, 1000);
  return RETRY_BASE_MS * 4 ** (attempts - 1);
}

/** A reason safe to store and show: GitHub errors carry only the status and endpoint, never bodies or tokens. */
export function describeSyncError(err: unknown): string {
  if (err instanceof GitHubApiError) {
    if (err.rateLimited) return "GitHub rate limit reached; the import will be retried";
    if (err.status === 404) return "GitHub reports the repository as not found for this installation";
    return `GitHub API error (${err.status})`;
  }
  return "Unexpected error while importing issues";
}
