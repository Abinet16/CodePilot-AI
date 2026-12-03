import type { RepositorySummary, TaskJobKey } from "@codepilot/contracts";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ModulesContainer } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import type TestAgent from "supertest/lib/agent";
import { AppModule } from "../src/app.module";
import { GITHUB_API } from "../src/github/github.client";
import { configureApp } from "../src/main";
import { TaskQueue } from "../src/tasks/task-queue";
import { FakeGitHub, repo } from "./fake-github";

Object.assign(process.env, {
  NODE_ENV: "test",
  WEB_ORIGIN: "http://localhost:3000",
  GITHUB_APP_ID: "1",
  GITHUB_APP_SLUG: "codepilot-test",
  GITHUB_APP_PRIVATE_KEY_PATH: "/not/read/because/github/is/faked",
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  GITHUB_WEBHOOK_SECRET: "matrix-webhook-secret",
});

const base = Date.now() * 1000 + 600;
const ids = { admin: base + 1, writer: base + 2, reader: base + 3, outsider: base + 4, installation: base + 10, target: base + 20, other: base + 21 };
const SHA = "a".repeat(40);

class FakeTaskQueue {
  async enqueue(_taskId: string, _key?: TaskJobKey): Promise<void> {}
  async remove(_taskId: string, _keys: TaskJobKey[]): Promise<void> {}
}

type Role = "anonymous" | "outsider" | "reader" | "writer" | "admin";

/**
 * Who may call a route:
 * - public: no session needed; `anonymous` is the status anyone gets.
 * - session: any signed-in user; results are filtered to what they can see.
 * - read / write / maintain: scoped to one repository, needing at least READ,
 *   WRITE, or MAINTAIN there. Users without access get 404, never 403.
 */
type Access = { kind: "public"; anonymous: number } | { kind: "session" } | { kind: "read" | "write" | "maintain" };

interface Target {
  path: string;
  body?: object;
}

interface RouteCase {
  access: Access;
  /** Builds a fresh target in the protected repository, in the state the route needs to succeed. */
  target: () => Promise<Target>;
  /** Status of a successful call by a user with enough permission. */
  ok: number;
}

/** Every route the API serves, as "METHOD /api/path" with Nest's `:param` syntax. */
function discoverRoutes(app: NestExpressApplication): string[] {
  const routes: string[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!controller) continue;
      const prefix = String(Reflect.getMetadata(PATH_METADATA, controller) ?? "");
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        // Read descriptors, not properties: getters on the prototype would run without an instance.
        const handler = Object.getOwnPropertyDescriptor(controller.prototype, name)?.value as unknown;
        if (name === "constructor" || typeof handler !== "function") continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        const routePath = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        if (method === undefined || routePath === undefined) continue;
        for (const p of Array.isArray(routePath) ? routePath : [routePath]) {
          const full = ["api", prefix, p].map((s) => s.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
          routes.push(`${RequestMethod[method]} /${full}`);
        }
      }
    }
  }
  return routes.sort();
}

/**
 * The authorization matrix: every endpoint is called as an anonymous visitor,
 * a user without access to the repository, a READ collaborator, a WRITE
 * collaborator, and an admin. A route added without an entry here fails the
 * first test, so new endpoints cannot skip this review.
 */
describe("authorization matrix over every API route (PostgreSQL)", () => {
  let app: NestExpressApplication;
  const prisma = new PrismaClient();
  const github = new FakeGitHub();
  const agents = {} as Record<Exclude<Role, "anonymous">, TestAgent>;
  let target: RepositorySummary;
  let adminId: string;
  let seq = 0;

  async function login(code: string): Promise<TestAgent> {
    const agent = request.agent(app.getHttpServer());
    const start = await agent.get("/api/auth/github/login").expect(302);
    const state = new URL(start.headers.location as string).searchParams.get("state");
    await agent.get(`/api/auth/github/callback?code=${code}&state=${state}`).expect(302);
    return agent;
  }

  function send(agent: TestAgent | null, method: string, t: Target) {
    const client = agent ?? request(app.getHttpServer());
    const verb = method.toLowerCase() as "get" | "post" | "put" | "patch" | "delete";
    const req = client[verb](t.path);
    return t.body ? req.send(t.body) : req;
  }

  async function task(status: "QUEUED" | "AWAITING_PLAN_APPROVAL" | "READY_FOR_REVIEW" = "QUEUED"): Promise<string> {
    const n = ++seq;
    const created = await prisma.agentTask.create({
      data: { repositoryId: target.id, requestedById: adminId, description: `Matrix task ${n} for the authorization review`, status, baseSha: SHA },
    });
    if (status === "QUEUED") return created.id;
    const plan = await prisma.implementationPlan.create({
      data: {
        taskId: created.id,
        version: 1,
        model: "claude-opus-5-5",
        status: status === "READY_FOR_REVIEW" ? "APPROVED" : "PROPOSED",
        planJson: {
          summary: "Round up",
          assumptions: [],
          affectedFiles: [{ path: "src/a.ts", change: "modify", reason: "bug" }],
          implementationSteps: ["Use Math.ceil"],
          testPlan: ["test"],
          risks: [],
        },
      },
    });
    if (status === "READY_FOR_REVIEW") await patch(created.id, plan.id, "VERIFIED");
    return created.id;
  }

  async function patch(taskId: string, planId: string, status: "PROPOSED" | "VERIFIED" = "PROPOSED"): Promise<void> {
    const run = await prisma.agentRun.create({ data: { taskId, attemptNumber: 1, stage: "GENERATING_PATCH", model: "claude-opus-5-5", status: "SUCCEEDED" } });
    await prisma.patch.create({
      data: {
        taskId,
        version: 1,
        planId,
        runId: run.id,
        baseSha: SHA,
        branchName: `codepilot/matrix-${taskId.slice(0, 8)}`,
        commitSha: "c".repeat(40),
        treeSha: "e".repeat(40),
        summary: "Round up",
        commitMessage: "Round up",
        model: "claude-opus-5-5",
        patchContent: "diff",
        diffHash: "f".repeat(64),
        files: [],
        unchangedPlanFiles: [],
        additions: 1,
        deletions: 1,
        status,
      },
    });
  }

  const checks = {
    install: null,
    checks: [{ id: "test", kind: "test", executable: "pnpm", args: ["run", "test"], timeoutMs: 60_000 }],
  };

  const matrix: Record<string, RouteCase> = {
    "GET /api/health": { access: { kind: "public", anonymous: 200 }, target: async () => ({ path: "/api/health" }), ok: 200 },
    // Liveness for orchestrators: public, returns no data, and answers whatever the database and Redis do.
    "GET /api/health/live": { access: { kind: "public", anonymous: 200 }, target: async () => ({ path: "/api/health/live" }), ok: 200 },
    "GET /api/auth/github/login": { access: { kind: "public", anonymous: 302 }, target: async () => ({ path: "/api/auth/github/login" }), ok: 302 },
    // Without the state cookie from /login, the callback refuses before talking to GitHub.
    "GET /api/auth/github/callback": {
      access: { kind: "public", anonymous: 400 },
      target: async () => ({ path: "/api/auth/github/callback?code=x&state=y" }),
      ok: 400,
    },
    "POST /api/auth/logout": { access: { kind: "public", anonymous: 204 }, target: async () => ({ path: "/api/auth/logout" }), ok: 204 },
    "GET /api/github/setup": { access: { kind: "public", anonymous: 302 }, target: async () => ({ path: "/api/github/setup?installation_id=1" }), ok: 302 },
    // Authenticated by its HMAC signature, not a session; covered in depth by the webhook suites.
    "POST /api/github/webhooks": { access: { kind: "public", anonymous: 401 }, target: async () => ({ path: "/api/github/webhooks", body: { zen: "hi" } }), ok: 401 },

    "GET /api/auth/me": { access: { kind: "session" }, target: async () => ({ path: "/api/auth/me" }), ok: 200 },
    "GET /api/github/install": { access: { kind: "session" }, target: async () => ({ path: "/api/github/install" }), ok: 302 },
    "GET /api/dashboard": { access: { kind: "session" }, target: async () => ({ path: "/api/dashboard" }), ok: 200 },
    "GET /api/usage": { access: { kind: "session" }, target: async () => ({ path: "/api/usage" }), ok: 200 },
    "GET /api/repositories": { access: { kind: "session" }, target: async () => ({ path: "/api/repositories" }), ok: 200 },
    "GET /api/tasks": { access: { kind: "session" }, target: async () => ({ path: "/api/tasks?limit=100" }), ok: 200 },

    "GET /api/repositories/:id": { access: { kind: "read" }, target: async () => ({ path: `/api/repositories/${target.id}` }), ok: 200 },
    "GET /api/repositories/:id/issues": { access: { kind: "read" }, target: async () => ({ path: `/api/repositories/${target.id}/issues` }), ok: 200 },
    "GET /api/repositories/:id/checks": { access: { kind: "read" }, target: async () => ({ path: `/api/repositories/${target.id}/checks` }), ok: 200 },
    "GET /api/tasks/:id": { access: { kind: "read" }, target: async () => ({ path: `/api/tasks/${await task()}` }), ok: 200 },
    "GET /api/tasks/:id/patches/:version": {
      access: { kind: "read" },
      target: async () => ({ path: `/api/tasks/${await task("READY_FOR_REVIEW")}/patches/1` }),
      ok: 200,
    },

    "PATCH /api/repositories/:id": { access: { kind: "write" }, target: async () => ({ path: `/api/repositories/${target.id}`, body: { enabled: true } }), ok: 200 },
    "POST /api/tasks": {
      access: { kind: "write" },
      target: async () => ({ path: "/api/tasks", body: { repositoryId: target.id, description: "Fix the pagination off-by-one error" } }),
      ok: 201,
    },
    "POST /api/tasks/:id/cancel": { access: { kind: "write" }, target: async () => ({ path: `/api/tasks/${await task()}/cancel` }), ok: 200 },
    "POST /api/tasks/:id/plan/approve": {
      access: { kind: "write" },
      target: async () => ({ path: `/api/tasks/${await task("AWAITING_PLAN_APPROVAL")}/plan/approve`, body: { version: 1 } }),
      ok: 200,
    },
    "POST /api/tasks/:id/plan/request-changes": {
      access: { kind: "write" },
      target: async () => ({
        path: `/api/tasks/${await task("AWAITING_PLAN_APPROVAL")}/plan/request-changes`,
        body: { version: 1, feedback: "Please also cover an empty list" },
      }),
      ok: 200,
    },
    "POST /api/tasks/:id/pull-request": {
      access: { kind: "write" },
      target: async () => ({ path: `/api/tasks/${await task("READY_FOR_REVIEW")}/pull-request`, body: { patchVersion: 1 } }),
      ok: 200,
    },

    "PUT /api/repositories/:id/checks": { access: { kind: "maintain" }, target: async () => ({ path: `/api/repositories/${target.id}/checks`, body: checks }), ok: 200 },
  };

  beforeAll(async () => {
    const installation = { id: ids.installation, account: { login: "acme" }, suspended_at: null };
    const targetRepo = (permission: "admin" | "push" | "pull") => repo(ids.target, "acme", `m-target-${base}`, permission);
    const account = (key: keyof typeof ids, repositories: ReturnType<typeof repo>[]) => ({
      user: { id: ids[key], login: `m-${key}-${base}`, name: null, email: null, avatar_url: null },
      installations: [{ installation, repositories }],
    });
    github.accounts.set("m-admin", account("admin", [targetRepo("admin")]));
    github.accounts.set("m-writer", account("writer", [targetRepo("push")]));
    github.accounts.set("m-reader", account("reader", [targetRepo("pull")]));
    // Signed in, with access to another repository of the same installation, but not the target.
    github.accounts.set("m-outsider", account("outsider", [repo(ids.other, "acme", `m-other-${base}`, "admin")]));

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GITHUB_API)
      .useValue(github)
      .overrideProvider(TaskQueue)
      .useValue(new FakeTaskQueue())
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
    configureApp(app);
    await app.init();

    for (const role of ["admin", "writer", "reader", "outsider"] as const) agents[role] = await login(`m-${role}`);
    target = ((await agents.admin.get("/api/repositories").expect(200)).body as RepositorySummary[]).find((r) => r.name === `m-target-${base}`)!;
    await agents.admin.patch(`/api/repositories/${target.id}`).send({ enabled: true }).expect(200);
    adminId = (await prisma.user.findUniqueOrThrow({ where: { githubId: BigInt(ids.admin) } })).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("has an entry for every route the API serves, and no stale entries", () => {
    expect(discoverRoutes(app)).toEqual(Object.keys(matrix).sort());
  });

  const protectedCases = () => Object.entries(matrix).filter(([, c]) => c.access.kind !== "public");

  it("rejects every non-public route without a session, and with a revoked or forged one", async () => {
    const revoked = await login("m-reader");
    await revoked.post("/api/auth/logout").expect(204);
    for (const [route, c] of protectedCases()) {
      const method = route.split(" ")[0]!;
      const t = await c.target();
      await send(null, method, t).expect(401);
      await send(revoked, method, t).expect(401);
      await send(null, method, t).set("Cookie", "cp_session=forged-session-token").expect(401);
    }
  });

  it("answers public routes the same way with or without a session", async () => {
    for (const [route, c] of Object.entries(matrix)) {
      if (c.access.kind !== "public") continue;
      const method = route.split(" ")[0]!;
      const anonymous = c.access.anonymous;
      const res = await send(null, method, await c.target());
      // Health reports 503 when Redis or PostgreSQL is unreachable; still public, never 401.
      if (route === "GET /api/health") expect([200, 503]).toContain(res.status);
      else expect(res.status).toBe(anonymous);
    }
  });

  it("hides repository-scoped routes from users without access: 404, never 403", async () => {
    for (const [route, c] of protectedCases()) {
      if (c.access.kind === "session") continue;
      const method = route.split(" ")[0]!;
      const res = await send(agents.outsider, method, await c.target());
      expect({ route, status: res.status }).toEqual({ route, status: 404 });
    }
  });

  it("shows signed-in users only what they can access on session-wide routes", async () => {
    const visible = await task();
    for (const [route, c] of protectedCases()) {
      if (c.access.kind !== "session") continue;
      const method = route.split(" ")[0]!;
      const res = await send(agents.outsider, method, await c.target());
      expect({ route, status: res.status }).toEqual({ route, status: c.ok });
      expect(JSON.stringify(res.body)).not.toContain(target.id);
      expect(JSON.stringify(res.body)).not.toContain(visible);
    }
    const tasks = (await agents.reader.get("/api/tasks?limit=100").expect(200)).body as { items: Array<{ id: string }> };
    expect(tasks.items.map((t) => t.id)).toContain(visible);
  });

  it("lets READ collaborators read but not change anything", async () => {
    for (const [route, c] of protectedCases()) {
      const method = route.split(" ")[0]!;
      const res = await send(agents.reader, method, await c.target());
      const expected = c.access.kind === "read" || c.access.kind === "session" ? c.ok : 403;
      expect({ route, status: res.status }).toEqual({ route, status: expected });
    }
  });

  it("lets WRITE collaborators run tasks but not configure what executes", async () => {
    for (const [route, c] of protectedCases()) {
      const method = route.split(" ")[0]!;
      const res = await send(agents.writer, method, await c.target());
      const expected = c.access.kind === "maintain" ? 403 : c.ok;
      expect({ route, status: res.status }).toEqual({ route, status: expected });
    }
  });

  it("lets admins call every route", async () => {
    for (const [route, c] of protectedCases()) {
      const method = route.split(" ")[0]!;
      const res = await send(agents.admin, method, await c.target());
      expect({ route, status: res.status }).toEqual({ route, status: c.ok });
    }
  });

  it("changes nothing when a mutation is refused", async () => {
    const queued = await task();
    const awaiting = await task("AWAITING_PLAN_APPROVAL");
    await agents.reader.post(`/api/tasks/${queued}/cancel`).expect(403);
    await agents.outsider.post(`/api/tasks/${queued}/cancel`).expect(404);
    await agents.reader.post(`/api/tasks/${awaiting}/plan/approve`).send({ version: 1 }).expect(403);
    await agents.outsider.post(`/api/tasks/${awaiting}/plan/approve`).send({ version: 1 }).expect(404);
    await agents.writer.put(`/api/repositories/${target.id}/checks`).send(checks).expect(403);

    expect((await prisma.agentTask.findUniqueOrThrow({ where: { id: queued } })).status).toBe("QUEUED");
    expect((await prisma.agentTask.findUniqueOrThrow({ where: { id: awaiting } })).status).toBe("AWAITING_PLAN_APPROVAL");
    expect((await prisma.implementationPlan.findFirstOrThrow({ where: { taskId: awaiting } })).status).toBe("PROPOSED");
    expect(await prisma.auditLog.count({ where: { taskId: { in: [queued, awaiting] } } })).toBe(0);
  });

  it("refuses cross-site shaped requests: non-JSON bodies never reach a mutation, and the session cookie is SameSite", async () => {
    // A cross-site form can only send form-encoded, multipart, or text bodies; the API takes JSON only.
    // (The +1 below is the queued task the cancel attempt targets.)
    const before = await prisma.agentTask.count({ where: { repositoryId: target.id } });
    const form = `repositoryId=${target.id}&description=Fix+the+pagination+off-by-one+error`;
    const json = JSON.stringify({ repositoryId: target.id, description: "Fix the pagination off-by-one error" });
    await agents.admin.post("/api/tasks").type("form").send(form).expect(415);
    await agents.admin.post("/api/tasks").set("Content-Type", "text/plain").send(json).expect(415);
    await agents.admin.post("/api/tasks").set("Content-Type", "multipart/form-data; boundary=x").send(`--x\r\nContent-Disposition: form-data; name="repositoryId"\r\n\r\n${target.id}\r\n--x--\r\n`).expect(415);
    await agents.admin.patch(`/api/repositories/${target.id}`).type("form").send("enabled=false").expect(415);
    const queued = await task();
    await agents.admin.post(`/api/tasks/${queued}/cancel`).type("form").send("x=1").expect(415);
    expect(await prisma.agentTask.count({ where: { repositoryId: target.id } })).toBe(before + 1);
    expect((await prisma.repository.findUniqueOrThrow({ where: { id: target.id } })).enabled).toBe(true);
    expect((await prisma.agentTask.findUniqueOrThrow({ where: { id: queued } })).status).toBe("QUEUED");

    const agent = request.agent(app.getHttpServer());
    const start = await agent.get("/api/auth/github/login").expect(302);
    const state = new URL(start.headers.location as string).searchParams.get("state");
    const done = await agent.get(`/api/auth/github/callback?code=m-reader&state=${state}`).expect(302);
    const session = (done.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("cp_session="))!;
    expect(session).toMatch(/; HttpOnly/i);
    expect(session).toMatch(/; SameSite=Lax/i);
  });
});
