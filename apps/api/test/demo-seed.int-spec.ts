import { ImplementationPlanSchema } from "@codepilot/contracts";
import { PrismaClient } from "@prisma/client";
import { DashboardService } from "../src/dashboard/dashboard.service";
import { DEMO, removeDemoData, seedDemoData } from "../src/demo/demo-data";
import type { PrismaService } from "../src/prisma/prisma.service";
import { TaskLister } from "../src/tasks/task-lister";

describe("demo seed (PostgreSQL)", () => {
  const prisma = new PrismaClient();
  const dashboard = new DashboardService(prisma as PrismaService, new TaskLister(prisma as PrismaService));

  afterAll(async () => {
    await removeDemoData(prisma);
    await prisma.$disconnect();
  });

  it("loads tasks in every review state that the dashboard shows", async () => {
    const summary = await seedDemoData(prisma);
    expect(summary.tasks.map((t) => t.status).sort()).toEqual(
      ["AWAITING_PLAN_APPROVAL", "CANCELLED", "FAILED", "PR_OPENED", "QUEUED", "READY_FOR_REVIEW"].sort(),
    );
    expect(summary.tasks.every((t) => t.description.startsWith("[demo] "))).toBe(true);

    const overview = await dashboard.overview(summary.userId);
    expect(overview.recent).toHaveLength(6);
    expect(overview.needsReview.map((t) => t.status).sort()).toEqual(["AWAITING_PLAN_APPROVAL", "READY_FOR_REVIEW"]);
    expect(overview.pullRequests.DRAFT).toBe(1);
    expect(overview.repositories).toEqual({ visible: 1, enabled: 1 });
    expect(overview.usage.inputTokens).toBeGreaterThan(0);
    expect(overview.usage.estimatedCostUsd).toBeGreaterThan(0);

    // Plans are valid contract plans; patches carry a diff; checks both passed and failed.
    const plans = await prisma.implementationPlan.findMany({ where: { task: { repositoryId: summary.repositoryId } } });
    expect(plans.every((p) => ImplementationPlanSchema.safeParse(p.planJson).success)).toBe(true);
    const patches = await prisma.patch.findMany({ where: { task: { repositoryId: summary.repositoryId } } });
    expect(patches.every((p) => p.patchContent.startsWith("diff --git"))).toBe(true);
    const runs = await prisma.testRun.groupBy({ by: ["status"], where: { task: { repositoryId: summary.repositoryId } }, _count: { _all: true } });
    expect(Object.fromEntries(runs.map((r) => [r.status, r._count._all]))).toEqual({ PASSED: 2, FAILED: 2 });
  });

  it("is idempotent: seeding again replaces the demo data instead of duplicating it", async () => {
    await seedDemoData(prisma);
    const second = await seedDemoData(prisma);
    expect(await prisma.user.count({ where: { githubId: DEMO.userGithubId } })).toBe(1);
    expect(await prisma.repository.count({ where: { githubRepoId: DEMO.repoGithubId } })).toBe(1);
    expect(await prisma.agentTask.count({ where: { repositoryId: second.repositoryId } })).toBe(6);
    expect(await prisma.usageRecord.count({ where: { userId: second.userId } })).toBe(8);
  });

  it("removes only demo rows", async () => {
    const other = await prisma.user.create({ data: { githubId: BigInt(Date.now()) * 1000n + 7n, githubLogin: "not-demo" } });
    await removeDemoData(prisma);
    expect(await prisma.user.count({ where: { githubId: DEMO.userGithubId } })).toBe(0);
    expect(await prisma.githubInstallation.count({ where: { installationId: DEMO.installationId } })).toBe(0);
    expect(await prisma.user.findUnique({ where: { id: other.id } })).not.toBeNull();
    await prisma.user.delete({ where: { id: other.id } });
  });
});
