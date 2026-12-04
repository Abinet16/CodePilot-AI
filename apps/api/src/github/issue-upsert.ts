import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

/** An issue as GitHub reports it, from a webhook delivery or the REST listing. */
export interface IncomingIssue {
  number: number;
  title: string;
  body: string | null;
  state: "OPEN" | "CLOSED";
  /** GitHub's updated_at. Null only for deliveries that lack it. */
  githubUpdatedAt: Date | null;
}

type Db = Pick<Prisma.TransactionClient, "$executeRaw">;

/** Rows per INSERT statement. */
const BATCH = 100;

const github = (issue: IncomingIssue): string | null => issue.githubUpdatedAt?.toISOString() ?? null;

/** GitHub's `updated_at` as a Date, or null when absent or unparsable. */
export function githubTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Inserts or updates issues by (repository, issue number), the one write path
 * for issues from both webhooks and the backfill. A row is only overwritten
 * by state at least as new as what it holds (GitHub's updated_at), so a slow
 * backfill never rolls back a newer webhook delivery, and a late or
 * redelivered webhook never rolls back a newer backfill. The comparison runs
 * inside the INSERT, so concurrent writers cannot interleave between a read
 * and a write. Returns the number of rows inserted or changed.
 */
export async function upsertIssues(db: Db, repositoryId: string, issues: IncomingIssue[]): Promise<number> {
  // One row per number (the newest), so a statement never touches a row twice.
  const byNumber = new Map<number, IncomingIssue>();
  for (const issue of issues) {
    const seen = byNumber.get(issue.number);
    if (!seen || (issue.githubUpdatedAt?.getTime() ?? 0) >= (seen.githubUpdatedAt?.getTime() ?? 0)) byNumber.set(issue.number, issue);
  }
  const unique = [...byNumber.values()];

  let written = 0;
  for (let i = 0; i < unique.length; i += BATCH) {
    const rows = unique.slice(i, i + BATCH).map(
      (issue) =>
        // Timestamps are stored as UTC in timestamp(3) columns, like Prisma's own writes.
        // updated_at is GitHub's last update when known (what lists sort by), else the time of writing.
        Prisma.sql`(${randomUUID()}::uuid, ${repositoryId}::uuid, ${issue.number}, ${issue.title}, ${issue.body}, ${issue.state}::"IssueState",
          COALESCE(${github(issue)}::timestamptz, now()) AT TIME ZONE 'UTC', ${github(issue)}::timestamptz AT TIME ZONE 'UTC')`,
    );
    written += await db.$executeRaw`
      INSERT INTO "issues" ("id", "repository_id", "github_issue_number", "title", "body", "state", "updated_at", "github_updated_at")
      VALUES ${Prisma.join(rows)}
      ON CONFLICT ("repository_id", "github_issue_number") DO UPDATE SET
        "title" = EXCLUDED."title",
        "body" = EXCLUDED."body",
        "state" = EXCLUDED."state",
        "updated_at" = EXCLUDED."updated_at",
        "github_updated_at" = COALESCE(EXCLUDED."github_updated_at", "issues"."github_updated_at")
      WHERE EXCLUDED."github_updated_at" IS NULL
        OR "issues"."github_updated_at" IS NULL
        OR "issues"."github_updated_at" <= EXCLUDED."github_updated_at"`;
  }
  return written;
}
