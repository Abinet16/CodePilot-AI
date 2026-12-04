import type { IssuePage, RepositoryPage, TaskPage } from "@codepilot/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { PrismaClient } from "@prisma/client";
import type TestAgent from "supertest/lib/agent";
import { FakeGitHub, repo } from "./fake-github";
import { createTestApp, login, useTestEnvironment } from "./harness";

useTestEnvironment("lists-webhook-secret");

const base = Date.now() * 1000 + 800;
const ids = { alice: base + 1, bob: base + 2, installation: base + 10, r1: base + 20, r2: base + 21, r3: base + 22, r4: base + 23 };
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 9, minute, 0));

type Page<T> = { items: T[]; nextCursor: string | null };

/** Follows nextCursor from the first page to the last, `limit` items at a time. */
async function walk<T>(agent: TestAgent, path: string, limit: number): Promise<T[]> {
  const sep = path.includes("?") ? "&" : "?";
  const items: T[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 100; pages++) {
    const url: string = `${path}${sep}limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`;
    const page = (await agent.get(url).expect(200)).body as Page<T>;
    expect(page.items.length).toBeLessThanOrEqual(limit);
    items.push(...page.items);
    if (!page.nextCursor) return items;
    cursor = page.nextCursor;
  }
  throw new Error("too many pages");
}

/** Sorts rows by key then id, in one direction, as the API must. */
function expected<R extends { id: string }>(rows: R[], key: (r: R) => number | string, order: "asc" | "desc"): string[] {
  const sign = order === "asc" ? 1 : -1;
  return [...rows]
    .sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      if (ka !== kb) return (ka < kb ? -1 : 1) * sign;
      return (a.id < b.id ? -1 : 1) * sign;
    })
    .map((r) => r.id);
}

/**
 * Cursor pagination and sorting on /tasks, /repositories, and
 * /repositories/:id/issues: every sort and direction walks the whole list
 * once, in order, with ties broken by id; bad sorts and cursors are 400; and
 * nothing outside the caller's repository access ever appears.
 */
describe("list sorting and pagination (PostgreSQL)", () => {
  let app: NestExpressApplication;
  const prisma = new PrismaClient();
  const github = new FakeGitHub();
  let alice: TestAgent;
  let bob: TestAgent;
  const repoIds: Record<"r1" | "r2" | "r3" | "r4", string> = { r1: "", r2: "", r3: "", r4: "" };
  const tasks: Array<{ id: string; createdAt: Date; lastEventAt: Date }> = [];

  beforeAll(async () => {
    const installation = { id: ids.installation, account: { login: "acme" }, suspended_at: null };
    const owner = (n: number) => `l-owner-${n}-${base}`;
    github.accounts.set("l-alice", {
      user: { id: ids.alice, login: `l-alice-${base}`, name: null, email: null, avatar_url: null },
      installations: [
        {
          installation,
          // Two owners and names chosen so owner, then name, decides the order.
          repositories: [
            repo(ids.r1, owner(1), "zeta", "admin"),
            repo(ids.r2, owner(2), "alpha", "admin"),
            repo(ids.r3, owner(1), "alpha", "admin"),
            repo(ids.r4, owner(2), "beta", "push"),
          ],
        },
      ],
    });
    github.accounts.set("l-bob", {
      user: { id: ids.bob, login: `l-bob-${base}`, name: null, email: null, avatar_url: null },
      installations: [{ installation, repositories: [repo(ids.r1, owner(1), "zeta", "pull")] }],
    });
    app = await createTestApp(github);
    alice = await login(app, "l-alice");
    bob = await login(app, "l-bob");
    for (const key of ["r1", "r2", "r3", "r4"] as const) {
      repoIds[key] = (await prisma.repository.findUniqueOrThrow({ where: { githubRepoId: BigInt(ids[key]) } })).id;
    }

    // Seven tasks on r1: creation times with a tie, and last activity in a different order (also with a tie).
    const aliceId = (await prisma.user.findUniqueOrThrow({ where: { githubId: BigInt(ids.alice) } })).id;
    const created = [0, 1, 1, 2, 3, 4, 5];
    const activity = [50, 10, 30, 30, 20, 40, 60];
    for (let i = 0; i < created.length; i++) {
      const task = await prisma.agentTask.create({
        data: { repositoryId: repoIds.r1, requestedById: aliceId, description: `List task ${i} for the pagination tests`, createdAt: at(created[i]!) },
      });
      await prisma.taskEvent.create({ data: { taskId: task.id, eventType: "status_changed", toStatus: "QUEUED", createdAt: at(activity[i]!) } });
      const row = await prisma.agentTask.findUniqueOrThrow({ where: { id: task.id } });
      tasks.push({ id: row.id, createdAt: row.createdAt, lastEventAt: row.lastEventAt });
    }
    // One task on r2, which Bob cannot see.
    await prisma.agentTask.create({ data: { repositoryId: repoIds.r2, requestedById: aliceId, description: "Hidden from Bob, on another repository" } });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("keeps each task's last activity in the row, following its newest event", () => {
    expect(tasks.map((t) => t.lastEventAt.getTime())).toEqual([50, 10, 30, 30, 20, 40, 60].map((m) => at(m).getTime()));
  });

  describe("GET /tasks", () => {
    const path = () => `/api/tasks?repositoryId=${repoIds.r1}`;

    it.each([
      ["createdAt", "desc"],
      ["createdAt", "asc"],
      ["updatedAt", "desc"],
      ["updatedAt", "asc"],
    ] as const)("walks every page in %s %s order with ties broken by id", async (sort, order) => {
      const key = (t: (typeof tasks)[number]) => (sort === "createdAt" ? t.createdAt : t.lastEventAt).getTime();
      const want = expected(tasks, key, order);
      for (const limit of [1, 2, 3, 7, 100]) {
        const got = await walk<TaskPage["items"][number]>(alice, `${path()}&sort=${sort}&order=${order}`, limit);
        expect(got.map((t) => t.id)).toEqual(want);
      }
      const page = (await alice.get(`${path()}&sort=${sort}&order=${order}&limit=100`).expect(200)).body as TaskPage;
      expect(page.nextCursor).toBeNull();
      if (sort === "updatedAt") expect(page.items.map((t) => new Date(t.updatedAt).getTime())).toEqual(want.map((id) => tasks.find((t) => t.id === id)!.lastEventAt.getTime()));
    });

    it("keeps the default order (newest first) when no sort is given", async () => {
      const got = await walk<TaskPage["items"][number]>(alice, path(), 3);
      expect(got.map((t) => t.id)).toEqual(expected(tasks, (t) => t.createdAt.getTime(), "desc"));
    });

    it("refuses unknown sorts, directions, malformed cursors, and cursors from another sort", async () => {
      await alice.get(`${path()}&sort=title`).expect(400);
      await alice.get(`${path()}&order=sideways`).expect(400);
      await alice.get(`${path()}&cursor=not-base64-json`).expect(400);
      await alice.get(`${path()}&cursor=${"A".repeat(513)}`).expect(400);
      const first = (await alice.get(`${path()}&sort=createdAt&limit=2`).expect(200)).body as TaskPage;
      const res = await alice.get(`${path()}&sort=updatedAt&limit=2&cursor=${first.nextCursor}`).expect(400);
      expect(res.body.message).toMatch(/does not match/);
      await alice.get(`${path()}&sort=createdAt&order=asc&limit=2&cursor=${first.nextCursor}`).expect(400);
    });

    it("never shows tasks from repositories the caller cannot access, even with a crafted filter", async () => {
      const mine = await walk<TaskPage["items"][number]>(bob, "/api/tasks?sort=updatedAt", 2);
      expect(mine.every((t) => t.repositoryId === repoIds.r1)).toBe(true);
      expect(((await bob.get(`/api/tasks?repositoryId=${repoIds.r2}`).expect(200)).body as TaskPage).items).toEqual([]);
    });
  });

  describe("GET /repositories", () => {
    it("pages repositories by owner, then name, in both directions", async () => {
      const all = await walk<RepositoryPage["items"][number]>(alice, "/api/repositories", 100);
      const ours = all.filter((r) => r.owner.endsWith(`-${base}`)).map((r) => r.fullName);
      expect(ours).toEqual([`l-owner-1-${base}/alpha`, `l-owner-1-${base}/zeta`, `l-owner-2-${base}/alpha`, `l-owner-2-${base}/beta`]);
      expect((await walk<RepositoryPage["items"][number]>(alice, "/api/repositories", 1)).map((r) => r.id)).toEqual(all.map((r) => r.id));
      const desc = await walk<RepositoryPage["items"][number]>(alice, "/api/repositories?order=desc", 3);
      expect(desc.map((r) => r.id)).toEqual(all.map((r) => r.id).reverse());
    });

    it("shows only repositories the caller can access, and validates the query", async () => {
      const bobs = await walk<RepositoryPage["items"][number]>(bob, "/api/repositories", 1);
      expect(bobs.map((r) => r.id)).toEqual([repoIds.r1]);
      await alice.get("/api/repositories?limit=101").expect(400);
      await alice.get("/api/repositories?sort=stars").expect(400);
      await alice.get("/api/repositories?installation=1").expect(400);
      const first = (await alice.get("/api/repositories?limit=1").expect(200)).body as RepositoryPage;
      await alice.get(`/api/repositories?order=desc&cursor=${first.nextCursor}`).expect(400);
    });
  });

  describe("GET /repositories/:id/issues", () => {
    const issues: Array<{ id: string; number: number; updatedAt: Date }> = [];

    beforeAll(async () => {
      const updated = [5, 1, 3, 3, 9, 7];
      for (let i = 0; i < updated.length; i++) {
        const row = await prisma.issue.create({ data: { repositoryId: repoIds.r1, githubIssueNumber: 100 + i, title: `Issue ${i}`, updatedAt: at(updated[i]!) } });
        issues.push({ id: row.id, number: row.githubIssueNumber, updatedAt: row.updatedAt });
      }
      await prisma.issue.create({ data: { repositoryId: repoIds.r1, githubIssueNumber: 199, title: "Closed", state: "CLOSED" } });
    });

    it.each([
      ["updatedAt", "desc"],
      ["updatedAt", "asc"],
      ["number", "desc"],
      ["number", "asc"],
    ] as const)("walks every open issue in %s %s order", async (sort, order) => {
      const key = (i: (typeof issues)[number]) => (sort === "number" ? i.number : i.updatedAt.getTime());
      for (const limit of [1, 4, 100]) {
        const got = await walk<IssuePage["items"][number]>(bob, `/api/repositories/${repoIds.r1}/issues?sort=${sort}&order=${order}`, limit);
        expect(got.map((i) => i.id)).toEqual(expected(issues, key, order));
      }
    });

    it("hides other repositories' issues and refuses bad queries", async () => {
      await bob.get(`/api/repositories/${repoIds.r2}/issues`).expect(404);
      await bob.get(`/api/repositories/${repoIds.r1}/issues?sort=title`).expect(400);
      await bob.get(`/api/repositories/${repoIds.r1}/issues?state=CLOSED`).expect(400);
      await bob.get(`/api/repositories/${repoIds.r1}/issues?limit=0`).expect(400);
      const first = (await bob.get(`/api/repositories/${repoIds.r1}/issues?sort=number&limit=1`).expect(200)).body as IssuePage;
      await bob.get(`/api/repositories/${repoIds.r1}/issues?cursor=${first.nextCursor}`).expect(400);
    });
  });
});
