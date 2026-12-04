import { createHmac } from "node:crypto";
import type { AgentRunSummary, AuditLogPage, DashboardResponse, InstallationSummary, UserSettings } from "@codepilot/contracts";
import { DASHBOARD_LIMITS } from "@codepilot/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import type TestAgent from "supertest/lib/agent";
import { FakeGitHub, repo } from "./fake-github";
import { createTestApp, login, useTestEnvironment } from "./harness";

const WEBHOOK_SECRET = "read-endpoints-webhook-secret";
useTestEnvironment(WEBHOOK_SECRET);

const base = Date.now() * 1000 + 900;
const ids = {
  alice: base + 1,
  bob: base + 2,
  carol: base + 3,
  dave: base + 4,
  org: base + 10,
  personal: base + 11,
  shared: base + 20,
  aliceOnly: base + 21,
  personalRepo: base + 22,
};
const SHA = "b".repeat(40);

/**
 * The new read endpoints (installations, audit logs, task runs, user
 * settings) and the dashboard's recent pull requests and activity: what each
 * user sees follows their GitHub-derived repository access and nothing else.
 */
describe("read endpoints (PostgreSQL)", () => {
  let app: NestExpressApplication;
  const prisma = new PrismaClient();
  const github = new FakeGitHub();
  const agents = {} as Record<"alice" | "bob" | "carol" | "dave", TestAgent>;
  const repos = {} as Record<"shared" | "aliceOnly" | "personalRepo", string>;
  const users = {} as Record<"alice" | "bob" | "carol" | "dave", string>;
  let deliveries = 0;

  function webhook(event: string, payload: object) {
    const body = JSON.stringify(payload);
    return request(app.getHttpServer())
      .post("/api/github/webhooks")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", event)
      .set("X-GitHub-Delivery", `${base}-read-${++deliveries}`)
      .set("X-Hub-Signature-256", `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`)
      .send(body);
  }

  async function task(repositoryId: string, title: string): Promise<string> {
    const row = await prisma.agentTask.create({ data: { repositoryId, requestedById: users.alice, description: title, baseSha: SHA } });
    return row.id;
  }

  beforeAll(async () => {
    const org = { id: ids.org, account: { login: `r-org-${base}`, type: "Organization" }, suspended_at: null };
    const personal = { id: ids.personal, account: { login: `r-alice-${base}`, type: "User" }, suspended_at: null };
    const shared = (p: "admin" | "push" | "pull") => repo(ids.shared, `r-org-${base}`, "shared", p);
    const person = (key: "alice" | "bob" | "carol" | "dave") => ({ id: ids[key], login: `r-${key}-${base}`, name: null, email: null, avatar_url: null });
    github.accounts.set("r-alice", {
      user: person("alice"),
      installations: [
        { installation: org, repositories: [shared("admin"), repo(ids.aliceOnly, `r-org-${base}`, "secret", "admin")] },
        { installation: personal, repositories: [repo(ids.personalRepo, `r-alice-${base}`, "dotfiles", "admin")] },
      ],
    });
    github.accounts.set("r-bob", { user: person("bob"), installations: [{ installation: org, repositories: [shared("push")] }] });
    github.accounts.set("r-carol", { user: person("carol"), installations: [{ installation: org, repositories: [shared("pull")] }] });
    github.accounts.set("r-dave", { user: person("dave"), installations: [] });

    app = await createTestApp(github);
    for (const key of ["alice", "bob", "carol", "dave"] as const) {
      agents[key] = await login(app, `r-${key}`);
      users[key] = (await prisma.user.findUniqueOrThrow({ where: { githubId: BigInt(ids[key]) } })).id;
    }
    for (const key of ["shared", "aliceOnly", "personalRepo"] as const) {
      repos[key] = (await prisma.repository.findUniqueOrThrow({ where: { githubRepoId: BigInt(ids[key]) } })).id;
    }
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe("GET /installations", () => {
    it("lists installations through the user's repository access, counting only repositories they can see", async () => {
      await agents.alice.patch(`/api/repositories/${repos.shared}`).send({ enabled: true }).expect(200);
      const mine = ((await agents.alice.get("/api/installations").expect(200)).body as InstallationSummary[]).filter((i) => i.accountLogin.endsWith(`-${base}`));
      expect(mine.map((i) => i.accountLogin).sort()).toEqual([`r-alice-${base}`, `r-org-${base}`]);
      expect(mine.find((i) => i.installationId === ids.org)).toMatchObject({ accountType: "ORGANIZATION", status: "ACTIVE", suspended: false, repositoryCount: 2, enabledRepositoryCount: 1 });
      expect(mine.find((i) => i.installationId === ids.personal)).toMatchObject({ accountType: "USER", repositoryCount: 1, enabledRepositoryCount: 0 });

      // Bob reaches one repository of the organization's installation and nothing of Alice's own.
      const bobs = (await agents.bob.get("/api/installations").expect(200)).body as InstallationSummary[];
      expect(bobs.filter((i) => i.accountLogin.endsWith(`-${base}`))).toEqual([expect.objectContaining({ installationId: ids.org, repositoryCount: 1, enabledRepositoryCount: 1 })]);
      expect((await agents.dave.get("/api/installations").expect(200)).body).toEqual([]);
    });

    it("reports a suspended installation", async () => {
      await webhook("installation", { action: "suspend", installation: { id: ids.personal, account: { login: `r-alice-${base}`, type: "User" } } }).expect(200);
      const mine = (await agents.alice.get("/api/installations").expect(200)).body as InstallationSummary[];
      expect(mine.find((i) => i.installationId === ids.personal)).toMatchObject({ status: "SUSPENDED", suspended: true });
      await webhook("installation", { action: "unsuspend", installation: { id: ids.personal, account: { login: `r-alice-${base}` } } }).expect(200);
      const after = (await agents.alice.get("/api/installations").expect(200)).body as InstallationSummary[];
      // The type learned earlier is kept when a later delivery leaves it out.
      expect(after.find((i) => i.installationId === ids.personal)).toMatchObject({ status: "ACTIVE", accountType: "USER" });
    });
  });

  describe("GET /audit-logs", () => {
    it("shows a user their own entries and repository admins every entry about their repositories", async () => {
      // Bob (WRITE) disables and re-enables the shared repository; Alice is its admin.
      await agents.bob.patch(`/api/repositories/${repos.shared}`).send({ enabled: false }).expect(200);
      await agents.bob.patch(`/api/repositories/${repos.shared}`).send({ enabled: true }).expect(200);
      // Alice changes her private repository.
      await agents.alice.patch(`/api/repositories/${repos.aliceOnly}`).send({ enabled: true }).expect(200);

      const actionsOf = async (agent: TestAgent, query = "") =>
        ((await agent.get(`/api/audit-logs?limit=100${query}`).expect(200)).body as AuditLogPage).items;

      const aliceSees = await actionsOf(agents.alice);
      const bobsOnShared = aliceSees.filter((e) => e.actor?.id === users.bob && e.repository?.id === repos.shared).map((e) => e.action);
      expect(bobsOnShared).toEqual(["repository.enabled", "repository.disabled"]);
      expect(aliceSees.every((e) => e.actor?.id === users.alice || e.repository?.id === repos.shared)).toBe(true);
      expect(aliceSees.find((e) => e.action === "repository.disabled")).toMatchObject({ repository: { id: repos.shared, fullName: `r-org-${base}/shared` }, actor: { githubLogin: `r-bob-${base}` } });

      // Bob sees his own entries, but not Alice's private repository (he has no access) nor her entries.
      const bobSees = await actionsOf(agents.bob);
      expect(bobSees.length).toBeGreaterThan(0);
      expect(bobSees.every((e) => e.actor?.id === users.bob)).toBe(true);

      // Carol (READ) sees only her own sign-in entries, not Bob's changes to a repository she can read.
      const carolSees = await actionsOf(agents.carol);
      expect(carolSees.every((e) => e.actor?.id === users.carol)).toBe(true);
      expect(carolSees.map((e) => e.action)).toContain("auth.login");

      // The repository filter narrows, and never widens, what the caller can see.
      const filtered = await actionsOf(agents.alice, `&repositoryId=${repos.shared}`);
      expect(filtered.length).toBeGreaterThan(0);
      expect(filtered.every((e) => e.repository?.id === repos.shared)).toBe(true);
      expect(await actionsOf(agents.carol, `&repositoryId=${repos.aliceOnly}`)).toEqual([]);
    });

    it("keeps metadata redacted when it is read", async () => {
      await prisma.auditLog.create({
        data: {
          userId: users.bob,
          repositoryId: repos.shared,
          action: "test.legacy_entry",
          metadata: { token: "plain-value", note: "pushed with ghp_abcdefghijklmnopqrstuvwxyz0123456789", nested: { authorization: "Bearer abcdefghijklmnopqrstuvwxyz" } },
        },
      });
      const entry = ((await agents.alice.get("/api/audit-logs?limit=100").expect(200)).body as AuditLogPage).items.find((e) => e.action === "test.legacy_entry")!;
      expect(entry.metadata).toEqual({ token: "[redacted]", note: "pushed with [redacted]", nested: { authorization: "[redacted]" } });
      expect(JSON.stringify(entry)).not.toContain("ghp_");
    });

    it("pages newest first with a cursor and validates the query", async () => {
      const all = ((await agents.alice.get("/api/audit-logs?limit=100").expect(200)).body as AuditLogPage).items;
      const times = all.map((e) => Date.parse(e.createdAt));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const url: string = `/api/audit-logs?limit=2${cursor ? `&cursor=${cursor}` : ""}`;
        const page = (await agents.alice.get(url).expect(200)).body as AuditLogPage;
        walked.push(...page.items.map((e) => e.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(walked).toEqual(all.map((e) => e.id));
      await agents.alice.get("/api/audit-logs?limit=101").expect(400);
      await agents.alice.get("/api/audit-logs?cursor=bm9wZQ").expect(400);
      await agents.alice.get("/api/audit-logs?userId=x").expect(400);
      await request(app.getHttpServer()).get("/api/audit-logs").expect(401);
    });
  });

  describe("GET /tasks/:id/runs", () => {
    it("lists a visible task's model calls, oldest attempt first, and hides others' tasks", async () => {
      const id = await task(repos.shared, "Runs task: fix the flaky retry logic");
      for (const attemptNumber of [2, 1]) {
        await prisma.agentRun.create({
          data: { taskId: id, attemptNumber, stage: "PLANNING", model: "m", status: "SUCCEEDED", tokenUsage: { inputTokens: 10 * attemptNumber, outputTokens: 5 } },
        });
      }
      const runs = (await agents.carol.get(`/api/tasks/${id}/runs`).expect(200)).body as AgentRunSummary[];
      expect(runs.map((r) => [r.attemptNumber, r.inputTokens, r.outputTokens])).toEqual([
        [1, 10, 5],
        [2, 20, 5],
      ]);
      await agents.dave.get(`/api/tasks/${id}/runs`).expect(404);
      const hidden = await task(repos.aliceOnly, "Runs task on a private repository");
      await agents.bob.get(`/api/tasks/${hidden}/runs`).expect(404);
      await agents.bob.get("/api/tasks/00000000-0000-4000-8000-000000000000/runs").expect(404);
      await agents.bob.get("/api/tasks/nope/runs").expect(400);
    });
  });

  describe("user settings", () => {
    it("returns the defaults until saved, without creating a row", async () => {
      expect((await agents.carol.get("/api/me/settings").expect(200)).body).toEqual({ theme: "SYSTEM", updatedAt: null });
      expect(await prisma.userSettings.count({ where: { userId: users.carol } })).toBe(0);
    });

    it("saves the theme for the signed-in user only", async () => {
      const saved = (await agents.carol.patch("/api/me/settings").send({ theme: "DARK" }).expect(200)).body as UserSettings;
      expect(saved.theme).toBe("DARK");
      expect(saved.updatedAt).toEqual(expect.any(String));
      expect(((await agents.carol.get("/api/me/settings").expect(200)).body as UserSettings).theme).toBe("DARK");
      expect(((await agents.bob.get("/api/me/settings").expect(200)).body as UserSettings).theme).toBe("SYSTEM");
      await agents.carol.patch("/api/me/settings").send({ theme: "LIGHT" }).expect(200);
      expect(await prisma.userSettings.count({ where: { userId: users.carol } })).toBe(1);
    });

    it("rejects empty, unknown, and gate-weakening changes", async () => {
      for (const body of [{}, { theme: "blue" }, { theme: "DARK", requirePlanApproval: false }, { autoOpenPullRequests: true }, { userId: users.bob, theme: "DARK" }]) {
        const res = await agents.carol.patch("/api/me/settings").send(body).expect(400);
        expect(res.body.statusCode).toBe(400);
      }
      expect(((await agents.bob.get("/api/me/settings").expect(200)).body as UserSettings).theme).toBe("SYSTEM");
      await request(app.getHttpServer()).patch("/api/me/settings").send({ theme: "DARK" }).expect(401);
    });
  });

  describe("dashboard recent pull requests and activity", () => {
    it("shows the newest pull requests and task events on visible tasks, bounded, without event payloads", async () => {
      const prTasks: string[] = [];
      for (let i = 0; i < DASHBOARD_LIMITS.recentPullRequests + 2; i++) {
        const id = await task(repos.shared, `Dashboard PR task ${i}`);
        prTasks.push(id);
        await prisma.pullRequest.create({
          data: {
            taskId: id,
            repositoryId: repos.shared,
            githubPrNumber: 10_000 + (base % 10_000) * 10 + i,
            githubPrUrl: `https://github.com/r-org/shared/pull/${i}`,
            headSha: SHA,
            branchName: `codepilot/dash-${i}-${base}`,
            baseBranch: "main",
            status: i % 2 ? "OPEN" : "DRAFT",
            createdAt: new Date(Date.now() + i * 1000),
          },
        });
      }
      // A newer pull request and newer events on Alice's private repository, which Bob cannot see.
      const hidden = await task(repos.aliceOnly, "Dashboard hidden task");
      await prisma.pullRequest.create({
        data: {
          taskId: hidden,
          repositoryId: repos.aliceOnly,
          githubPrNumber: 20_000 + (base % 10_000),
          githubPrUrl: "https://github.com/r-org/secret/pull/1",
          headSha: SHA,
          branchName: `codepilot/hidden-${base}`,
          baseBranch: "main",
          createdAt: new Date(Date.now() + 60_000),
        },
      });
      for (let i = 0; i < DASHBOARD_LIMITS.recentActivity + 3; i++) {
        await prisma.taskEvent.create({
          data: { taskId: prTasks[0]!, eventType: "status_changed", fromStatus: "QUEUED", toStatus: "ANALYZING", payload: { secret: "do-not-show" }, createdAt: new Date(Date.now() + 120_000 + i) },
        });
      }
      await prisma.taskEvent.create({ data: { taskId: hidden, eventType: "status_changed", toStatus: "FAILED", createdAt: new Date(Date.now() + 600_000) } });

      const bobs = (await agents.bob.get("/api/dashboard").expect(200)).body as DashboardResponse;
      expect(bobs.recentPullRequests).toHaveLength(DASHBOARD_LIMITS.recentPullRequests);
      expect(bobs.recentPullRequests.map((p) => p.taskId)).toEqual(prTasks.slice(-DASHBOARD_LIMITS.recentPullRequests).reverse());
      expect(bobs.recentPullRequests[0]).toMatchObject({
        title: `Dashboard PR task ${DASHBOARD_LIMITS.recentPullRequests + 1}`,
        url: `https://github.com/r-org/shared/pull/${DASHBOARD_LIMITS.recentPullRequests + 1}`,
        status: "DRAFT", // index 6: even indexes are drafts
        repository: { id: repos.shared, fullName: `r-org-${base}/shared` },
      });
      expect(bobs.recentActivity).toHaveLength(DASHBOARD_LIMITS.recentActivity);
      expect(bobs.recentActivity.every((e) => e.repository.id === repos.shared && e.task.id === prTasks[0])).toBe(true);
      expect(bobs.recentActivity[0]).toMatchObject({ eventType: "status_changed", fromStatus: "QUEUED", toStatus: "ANALYZING", task: { title: "Dashboard PR task 0" } });
      const times = bobs.recentActivity.map((e) => Date.parse(e.createdAt));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      expect(JSON.stringify(bobs)).not.toContain("do-not-show");
      expect(JSON.stringify(bobs)).not.toContain(hidden);

      const alices = (await agents.alice.get("/api/dashboard").expect(200)).body as DashboardResponse;
      expect(alices.recentPullRequests[0]!.taskId).toBe(hidden);
      expect(alices.recentActivity[0]).toMatchObject({ task: { id: hidden }, toStatus: "FAILED" });

      const daves = (await agents.dave.get("/api/dashboard").expect(200)).body as DashboardResponse;
      expect(daves.recentPullRequests).toEqual([]);
      expect(daves.recentActivity).toEqual([]);
    });
  });
});
