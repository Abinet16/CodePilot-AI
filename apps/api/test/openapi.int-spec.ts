import type { RepositorySummary, TaskDetail } from "@codepilot/contracts";
import { ApiErrorSchema } from "@codepilot/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import type TestAgent from "supertest/lib/agent";
import { buildOpenApiDocument } from "../src/openapi/document";
import { API_ROUTES } from "../src/openapi/routes";
import { FakeGitHub, repo } from "./fake-github";
import { createTestApp, login, useTestEnvironment } from "./harness";
import { discoverRouteDetails } from "./routes";

useTestEnvironment("openapi-webhook-secret");

const base = Date.now() * 1000 + 950;
const ids = { user: base + 1, installation: base + 10, repository: base + 20 };
const SHA = "d".repeat(40);

/**
 * The OpenAPI document against the running API: the route registry matches
 * what Nest serves (paths, rate-limit policies, session guards), the document
 * is served publicly, and real responses validate against the documented
 * response schemas.
 */
describe("OpenAPI document and response contracts (PostgreSQL)", () => {
  let app: NestExpressApplication;
  const prisma = new PrismaClient();
  const github = new FakeGitHub();
  let agent: TestAgent;

  beforeAll(async () => {
    const installation = { id: ids.installation, account: { login: "acme", type: "Organization" }, suspended_at: null };
    github.accounts.set("o-user", {
      user: { id: ids.user, login: `o-user-${base}`, name: "O User", email: null, avatar_url: "https://avatars.example/o.png" },
      installations: [{ installation, repositories: [repo(ids.repository, "acme", `o-repo-${base}`, "admin")] }],
    });
    github.issues.set(`acme/o-repo-${base}`, [{ number: 7, title: "Imported", body: null, state: "open", updated_at: "2026-12-01T10:00:00Z" }]);
    app = await createTestApp(github);
    agent = await login(app, "o-user");
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("documents exactly the routes Nest serves, with the same rate-limit policy and session guard", () => {
    const served = discoverRouteDetails(app);
    expect(served.map((r) => r.key)).toEqual(API_ROUTES.map((r) => `${r.method} ${r.path}`).sort((a, b) => a.localeCompare(b)));
    for (const route of API_ROUTES) {
      const actual = served.find((r) => r.key === `${route.method} ${route.path}`)!;
      expect({ route: actual.key, rateLimit: actual.rateLimit, session: actual.session }).toEqual({
        route: actual.key,
        rateLimit: route.rateLimit,
        session: route.auth === "session",
      });
    }
  });

  it("serves the document publicly at /api/openapi.json", async () => {
    const res = await request(app.getHttpServer()).get("/api/openapi.json").expect(200).expect("Content-Type", /json/);
    expect(res.body).toEqual(buildOpenApiDocument());
    expect(res.body.openapi).toBe("3.1.0");
  });

  it("returns responses that validate against the documented schemas", async () => {
    const summary = ((await agent.get("/api/repositories").expect(200)).body.items as RepositorySummary[]).find((r) => r.name === `o-repo-${base}`)!;
    await agent.patch(`/api/repositories/${summary.id}`).send({ enabled: true }).expect(200);
    await agent.patch("/api/me/settings").send({ theme: "LIGHT" }).expect(200);
    const created = (await agent.post("/api/tasks").send({ repositoryId: summary.id, description: "Contract task: fix the date parser" }).expect(201)).body as TaskDetail;
    const taskId = await richTask(summary.id);

    const calls: Array<{ method: "GET" | "POST" | "PATCH"; path: string; route: string; body?: object }> = [
      { method: "GET", path: "/api/health/live", route: "/api/health/live" },
      { method: "GET", path: "/api/auth/me", route: "/api/auth/me" },
      { method: "GET", path: "/api/installations", route: "/api/installations" },
      { method: "GET", path: "/api/repositories?limit=1", route: "/api/repositories" },
      { method: "GET", path: `/api/repositories/${summary.id}`, route: "/api/repositories/:id" },
      { method: "GET", path: `/api/repositories/${summary.id}/issues`, route: "/api/repositories/:id/issues" },
      { method: "GET", path: `/api/repositories/${summary.id}/checks`, route: "/api/repositories/:id/checks" },
      { method: "POST", path: `/api/repositories/${summary.id}/issues/sync`, route: "/api/repositories/:id/issues/sync" },
      { method: "GET", path: "/api/tasks?sort=updatedAt", route: "/api/tasks" },
      { method: "GET", path: `/api/tasks/${created.id}`, route: "/api/tasks/:id" },
      { method: "GET", path: `/api/tasks/${taskId}`, route: "/api/tasks/:id" },
      { method: "GET", path: `/api/tasks/${taskId}/runs`, route: "/api/tasks/:id/runs" },
      { method: "GET", path: `/api/tasks/${taskId}/patches/1`, route: "/api/tasks/:id/patches/:version" },
      { method: "GET", path: "/api/dashboard", route: "/api/dashboard" },
      { method: "GET", path: "/api/usage?days=7", route: "/api/usage" },
      { method: "GET", path: "/api/audit-logs", route: "/api/audit-logs" },
      { method: "GET", path: "/api/me/settings", route: "/api/me/settings" },
      { method: "PATCH", path: "/api/me/settings", route: "/api/me/settings", body: { theme: "DARK" } },
    ];
    for (const call of calls) {
      const route = API_ROUTES.find((r) => r.method === call.method && r.path === call.route)!;
      const [status, spec] = Object.entries(route.responses)[0]!;
      const verb = call.method.toLowerCase() as "get" | "post" | "patch";
      const res = await (call.body ? agent[verb](call.path).send(call.body) : agent[verb](call.path)).expect(Number(status));
      const parsed = spec.schema!.safeParse(res.body);
      expect({ call: `${call.method} ${call.path}`, issues: parsed.success ? [] : parsed.error.issues }).toEqual({ call: `${call.method} ${call.path}`, issues: [] });
    }
  });

  it("documents error responses with the ApiError envelope the API actually sends", async () => {
    for (const res of [
      await request(app.getHttpServer()).get("/api/dashboard").expect(401),
      await agent.get("/api/tasks?sort=title").expect(400),
      await agent.get("/api/tasks/00000000-0000-4000-8000-000000000000").expect(404),
    ]) {
      expect(ApiErrorSchema.safeParse(res.body).success).toBe(true);
    }
  });

  /** A task with a plan, an analysis-free patch, checks, a pull request, and model calls, so every TaskDetail branch is filled. */
  async function richTask(repositoryId: string): Promise<string> {
    const user = await prisma.user.findUniqueOrThrow({ where: { githubId: BigInt(ids.user) } });
    const task = await prisma.agentTask.create({
      data: { repositoryId, requestedById: user.id, description: "Contract task with every section filled", status: "PR_OPENED", baseSha: SHA, branchName: `codepilot/o-${base}` },
    });
    const run = await prisma.agentRun.create({
      data: { taskId: task.id, attemptNumber: 1, stage: "PLANNING", model: "claude-opus-5-5", status: "SUCCEEDED", tokenUsage: { inputTokens: 100, outputTokens: 20 }, completedAt: new Date() },
    });
    const plan = await prisma.implementationPlan.create({
      data: {
        taskId: task.id,
        version: 1,
        status: "APPROVED",
        model: "claude-opus-5-5",
        runId: run.id,
        reviewedById: user.id,
        reviewedAt: new Date(),
        planJson: { summary: "s", assumptions: [], affectedFiles: [{ path: "a.ts", change: "modify", reason: "r" }], implementationSteps: ["x"], testPlan: [], risks: [] },
      },
    });
    const patch = await prisma.patch.create({
      data: {
        taskId: task.id,
        version: 1,
        planId: plan.id,
        runId: run.id,
        baseSha: SHA,
        branchName: `codepilot/o-${base}`,
        commitSha: "c".repeat(40),
        treeSha: "e".repeat(40),
        summary: "s",
        commitMessage: "Fix it",
        model: "claude-opus-5-5",
        patchContent: "diff --git a/a.ts b/a.ts",
        diffHash: "f".repeat(64),
        files: [{ path: "a.ts", change: "modify", additions: 1, deletions: 1 }],
        unchangedPlanFiles: [],
        additions: 1,
        deletions: 1,
        status: "SUBMITTED",
      },
    });
    await prisma.testRun.create({
      data: {
        taskId: task.id,
        patchId: patch.id,
        runnerImage: "codepilot/sandbox-node",
        status: "PASSED",
        startedAt: new Date(),
        completedAt: new Date(),
        results: { create: [{ position: 1, profileId: "test", kind: "test", command: "pnpm test", status: "PASSED", exitCode: 0, outputSummary: "ok", durationMs: 10 }] },
      },
    });
    await prisma.pullRequest.create({
      data: { taskId: task.id, repositoryId, patchId: patch.id, githubPrNumber: 50_000 + (base % 10_000), githubPrUrl: "https://github.com/acme/o/pull/1", headSha: SHA, branchName: `codepilot/o-${base}`, baseBranch: "main", status: "OPEN" },
    });
    await prisma.usageRecord.create({ data: { userId: user.id, taskId: task.id, runId: run.id, provider: "anthropic", model: "claude-opus-5-5", inputTokens: 100, outputTokens: 20, estimatedCost: "0.010000" } });
    await prisma.taskEvent.create({ data: { taskId: task.id, eventType: "status_changed", fromStatus: "OPENING_PR", toStatus: "PR_OPENED", payload: { number: 1 } } });
    return task.id;
  }
});
