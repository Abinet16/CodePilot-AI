import { createHmac } from "node:crypto";
import type { IssuePage, RepositorySummary } from "@codepilot/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import type TestAgent from "supertest/lib/agent";
import { GitHubApiError } from "../src/github/github.client";
import type { GitHubIssue, OpenIssueListing } from "../src/github/github.client";
import { ISSUE_SYNC_LEASE_MS, ISSUE_SYNC_MAX_ATTEMPTS, IssueSyncService } from "../src/github/issue-sync.service";
import { FakeGitHub, repo } from "./fake-github";
import { createTestApp, eventually, login, useTestEnvironment } from "./harness";

const WEBHOOK_SECRET = "issue-sync-webhook-secret";
useTestEnvironment(WEBHOOK_SECRET);

const base = Date.now() * 1000 + 700;
const ids = { admin: base + 1, writer: base + 2, reader: base + 3, outsider: base + 4, installation: base + 10, repo: base + 20, other: base + 21 };
const repoName = `s-repo-${base}`;
const fullName = `acme/${repoName}`;

const T0 = "2026-12-01T10:00:00Z";
const T1 = "2026-12-01T11:00:00Z";
const T2 = "2026-12-01T12:00:00Z";

function ghIssue(number: number, extra: Partial<GitHubIssue> = {}): GitHubIssue {
  return { number, title: `Issue ${number}`, body: `Body ${number}`, state: "open", updated_at: T0, ...extra };
}

/** A listing the test releases by hand, to observe the request returning before the import finishes. */
function gate(listing: OpenIssueListing) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  return { respond: async () => (await released, listing), release };
}

/**
 * Importing open issues when a repository is enabled: runs outside the
 * request, writes through the same upsert as the issues webhook (newer GitHub
 * state wins either way), records failures on the repository, retries them,
 * and never grants access.
 */
describe("issue backfill on enable (PostgreSQL)", () => {
  let app: NestExpressApplication;
  let sync: IssueSyncService;
  const prisma = new PrismaClient();
  const github = new FakeGitHub();
  const agents = {} as Record<"admin" | "writer" | "reader" | "outsider", TestAgent>;
  let repositoryId: string;
  let deliveries = 0;

  // Sweeps may also visit other suites' repositories in the shared database; count only this one.
  const callsFor = () => github.issueCalls.filter((c) => c === fullName).length;
  const repository = () => prisma.repository.findUniqueOrThrow({ where: { id: repositoryId } });
  const stored = (number: number) => prisma.issue.findUniqueOrThrow({ where: { repositoryId_githubIssueNumber: { repositoryId, githubIssueNumber: number } } });
  const settled = () =>
    eventually(async () => {
      const r = await repository();
      return r.issuesSyncStatus === "SUCCEEDED" || r.issuesSyncStatus === "FAILED" ? r : undefined;
    });

  function webhook(action: string, issue: object) {
    const body = JSON.stringify({ action, issue, repository: { id: ids.repo } });
    return request(app.getHttpServer())
      .post("/api/github/webhooks")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "issues")
      .set("X-GitHub-Delivery", `${base}-issues-${++deliveries}`)
      .set("X-Hub-Signature-256", `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`)
      .send(body);
  }

  async function enable(agent: TestAgent = agents.admin): Promise<RepositorySummary> {
    return (await agent.patch(`/api/repositories/${repositoryId}`).send({ enabled: true }).expect(200)).body as RepositorySummary;
  }

  beforeAll(async () => {
    const installation = { id: ids.installation, account: { login: "acme", type: "Organization" }, suspended_at: null };
    const target = (permission: "admin" | "push" | "pull") => repo(ids.repo, "acme", repoName, permission);
    const account = (key: keyof typeof ids, repositories: ReturnType<typeof repo>[]) => ({
      user: { id: ids[key], login: `s-${key}-${base}`, name: null, email: null, avatar_url: null },
      installations: [{ installation, repositories }],
    });
    github.accounts.set("s-admin", account("admin", [target("admin")]));
    github.accounts.set("s-writer", account("writer", [target("push")]));
    github.accounts.set("s-reader", account("reader", [target("pull")]));
    github.accounts.set("s-outsider", account("outsider", [repo(ids.other, "acme", `s-other-${base}`, "admin")]));

    app = await createTestApp(github);
    sync = app.get(IssueSyncService);
    for (const role of ["admin", "writer", "reader", "outsider"] as const) agents[role] = await login(app, `s-${role}`);
    repositoryId = (await prisma.repository.findUniqueOrThrow({ where: { githubRepoId: BigInt(ids.repo) } })).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("starts with no import until the repository is enabled", async () => {
    const summary = ((await agents.admin.get("/api/repositories?limit=100").expect(200)).body.items as RepositorySummary[]).find((r) => r.id === repositoryId)!;
    expect(summary.issueSync).toEqual({ status: null, syncedAt: null, importedCount: null, error: null });
  });

  it("imports open issues in the background when the repository is enabled, without holding up the request", async () => {
    const listing = gate({ issues: [ghIssue(1), ghIssue(2, { title: "Second", updated_at: T1 })], truncated: false });
    github.issueListing.set(fullName, listing.respond);

    const summary = await enable();
    // The response came back while GitHub had not answered yet.
    expect(summary.enabled).toBe(true);
    expect(["PENDING", "RUNNING"]).toContain(summary.issueSync.status);
    expect(await prisma.issue.count({ where: { repositoryId } })).toBe(0);

    listing.release();
    const done = await settled();
    expect(done).toMatchObject({ issuesSyncStatus: "SUCCEEDED", issuesSyncImported: 2, issuesSyncAttempts: 0, issuesSyncError: null });
    expect(done.issuesSyncedAt).not.toBeNull();
    github.issueListing.delete(fullName);

    const page = (await agents.reader.get(`/api/repositories/${repositoryId}/issues`).expect(200)).body as IssuePage;
    expect(page.items.map((i) => [i.number, i.title])).toEqual([
      [2, "Second"],
      [1, "Issue 1"],
    ]);
    // updatedAt is GitHub's, so lists order by activity on GitHub.
    expect(page.items[0]!.updatedAt).toBe(new Date(T1).toISOString());
    const detail = (await agents.reader.get(`/api/repositories/${repositoryId}`).expect(200)).body as RepositorySummary;
    expect(detail.issueSync).toMatchObject({ status: "SUCCEEDED", importedCount: 2, error: null });
  });

  it("does not duplicate issues when the repository is enabled again", async () => {
    github.issues.set(fullName, [ghIssue(1), ghIssue(2, { title: "Second", updated_at: T1 })]);
    await agents.admin.patch(`/api/repositories/${repositoryId}`).send({ enabled: false }).expect(200);
    const calls = callsFor();
    await enable();
    await eventually(async () => (callsFor() > calls && (await repository()).issuesSyncStatus === "SUCCEEDED" ? true : undefined));
    expect(await prisma.issue.count({ where: { repositoryId } })).toBe(2);
  });

  it("keeps the newer state when a webhook and the backfill race, whichever arrives last", async () => {
    // A webhook newer than the imported state is applied...
    await webhook("edited", { number: 1, title: "Edited on GitHub", body: null, state: "open", updated_at: T1 }).expect(200);
    expect((await stored(1)).title).toBe("Edited on GitHub");
    // ...and a backfill still carrying the older state (T0) does not roll it back.
    github.issues.set(fullName, [ghIssue(1), ghIssue(2, { title: "Second", updated_at: T1 })]);
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);
    await settled();
    expect(await stored(1)).toMatchObject({ title: "Edited on GitHub", state: "OPEN" });

    // A close delivered by webhook is not reopened by a stale backfill of the open issue.
    await webhook("closed", { number: 2, title: "Second", body: null, state: "closed", updated_at: T2 }).expect(200);
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);
    await settled();
    expect((await stored(2)).state).toBe("CLOSED");

    // A late (older) webhook delivery does not roll back newer state either.
    await webhook("edited", { number: 1, title: "Stale title", body: null, state: "open", updated_at: T0 }).expect(200);
    expect((await stored(1)).title).toBe("Edited on GitHub");

    // And a newer backfill wins over older webhook state.
    github.issues.set(fullName, [ghIssue(1, { title: "Renamed later", updated_at: T2 })]);
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);
    await settled();
    expect((await stored(1)).title).toBe("Renamed later");
  });

  it("leaves the repository enabled when GitHub fails, records why, and retries when due", async () => {
    github.issueListing.set(fullName, async () => {
      throw new GitHubApiError(502, `GET /repos/${fullName}/issues`);
    });
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);
    const failed = await settled();
    expect(failed).toMatchObject({ enabled: true, issuesSyncStatus: "FAILED", issuesSyncAttempts: 1, issuesSyncError: "GitHub API error (502)" });
    expect(failed.issuesSyncRetryAt!.getTime()).toBeGreaterThan(Date.now() + 30_000);
    const summary = (await agents.reader.get(`/api/repositories/${repositoryId}`).expect(200)).body as RepositorySummary;
    expect(summary.issueSync).toMatchObject({ status: "FAILED", error: "GitHub API error (502)" });

    // Not due yet: the sweep leaves it alone.
    const calls = callsFor();
    await sync.sweep();
    expect(callsFor()).toBe(calls);

    // Once due, the sweep retries it and the import succeeds.
    github.issueListing.delete(fullName);
    github.issues.set(fullName, [ghIssue(1, { title: "Renamed later", updated_at: T2 }), ghIssue(3)]);
    await sync.sweep(new Date(failed.issuesSyncRetryAt!.getTime() + 1_000));
    expect(await repository()).toMatchObject({ issuesSyncStatus: "SUCCEEDED", issuesSyncAttempts: 0, issuesSyncError: null, issuesSyncRetryAt: null });
    expect((await stored(3)).title).toBe("Issue 3");
  });

  it("waits as long as GitHub asks when rate limited", async () => {
    github.issueListing.set(fullName, async () => {
      throw new GitHubApiError(403, `GET /repos/${fullName}/issues`, 900);
    });
    const before = Date.now();
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);
    const failed = await settled();
    github.issueListing.delete(fullName);
    expect(failed.issuesSyncError).toBe("GitHub rate limit reached; the import will be retried");
    expect(failed.issuesSyncRetryAt!.getTime()).toBeGreaterThanOrEqual(before + 900_000);
  });

  it("stops retrying automatically after the attempt limit; a person can still retry", async () => {
    await prisma.repository.update({ where: { id: repositoryId }, data: { issuesSyncStatus: "FAILED", issuesSyncAttempts: ISSUE_SYNC_MAX_ATTEMPTS - 1, issuesSyncRetryAt: new Date(0) } });
    github.issueListing.set(fullName, async () => {
      throw new GitHubApiError(500, `GET /repos/${fullName}/issues`);
    });
    await sync.sweep();
    expect(await repository()).toMatchObject({ issuesSyncStatus: "FAILED", issuesSyncAttempts: ISSUE_SYNC_MAX_ATTEMPTS, issuesSyncRetryAt: null });

    const calls = callsFor();
    await sync.sweep(new Date(Date.now() + 365 * 24 * 3_600_000));
    expect(callsFor()).toBe(calls);

    github.issueListing.delete(fullName);
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);
    expect(await settled()).toMatchObject({ issuesSyncStatus: "SUCCEEDED", issuesSyncAttempts: 0 });
  });

  it("reclaims an import interrupted mid-run once its lease expires, and never runs two at once", async () => {
    const startedAt = new Date();
    await prisma.repository.update({ where: { id: repositoryId }, data: { issuesSyncStatus: "RUNNING", issuesSyncStartedAt: startedAt } });
    const calls = callsFor();
    // Within the lease: neither the sweep nor a person's request starts a second run.
    await sync.sweep();
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(callsFor()).toBe(calls);
    expect((await repository()).issuesSyncStatus).toBe("RUNNING");

    // After the lease (the process that claimed it died), the sweep takes it over.
    await sync.sweep(new Date(startedAt.getTime() + ISSUE_SYNC_LEASE_MS + 1_000));
    expect((await repository()).issuesSyncStatus).toBe("SUCCEEDED");
    expect(callsFor()).toBe(calls + 1);

    // Two replicas claiming the same pending import: one runs, the other skips.
    await prisma.repository.update({ where: { id: repositoryId }, data: { issuesSyncStatus: "PENDING" } });
    const outcomes = await Promise.all([sync.run(repositoryId), sync.run(repositoryId)]);
    expect(outcomes.sort()).toEqual(["skipped", "succeeded"]);
  });

  it("requires WRITE to request an import, hides the repository from outsiders, and refuses disabled repositories", async () => {
    await agents.reader.post(`/api/repositories/${repositoryId}/issues/sync`).expect(403);
    await agents.outsider.post(`/api/repositories/${repositoryId}/issues/sync`).expect(404);
    await request(app.getHttpServer()).post(`/api/repositories/${repositoryId}/issues/sync`).expect(401);
    await agents.writer.post(`/api/repositories/not-a-uuid/issues/sync`).expect(400);
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(202);

    const writer = await prisma.user.findUniqueOrThrow({ where: { githubId: BigInt(ids.writer) } });
    expect(await prisma.auditLog.count({ where: { userId: writer.id, repositoryId, action: "repository.issues_sync_requested" } })).toBeGreaterThan(0);

    await settled();
    await agents.admin.patch(`/api/repositories/${repositoryId}`).send({ enabled: false }).expect(200);
    await agents.writer.post(`/api/repositories/${repositoryId}/issues/sync`).expect(409);
    // A disabled repository is not imported even when an import is pending.
    await prisma.repository.update({ where: { id: repositoryId }, data: { issuesSyncStatus: "PENDING" } });
    expect(await sync.run(repositoryId)).toBe("skipped");
  });

  it("never grants access: imported issues stay invisible to users without access", async () => {
    await agents.outsider.get(`/api/repositories/${repositoryId}/issues`).expect(404);
    await agents.outsider.get(`/api/repositories/${repositoryId}`).expect(404);
    const outsider = await prisma.user.findUniqueOrThrow({ where: { githubId: BigInt(ids.outsider) } });
    expect(await prisma.repositoryAccess.count({ where: { userId: outsider.id, repositoryId } })).toBe(0);
  });
});
