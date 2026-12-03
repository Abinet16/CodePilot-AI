import { createHash } from "node:crypto";
import type { ImplementationPlan } from "@codepilot/contracts";
import { Prisma } from "@prisma/client";
import type { PrismaClient, TaskStatus } from "@prisma/client";

/**
 * Demo data for showing the dashboard without GitHub or a model provider.
 *
 * Everything is clearly marked: GitHub ids are negative (GitHub's are always
 * positive, so they can never collide with real accounts), the account and
 * owner are `codepilot-demo`, and every description starts with "[demo]".
 * Seeding deletes the previous demo rows first, so running it again resets
 * the demo instead of duplicating it. Nothing else in the database is touched.
 */
export const DEMO = {
  userGithubId: -1001n,
  installationId: -1001n,
  repoGithubId: -1001n,
  login: "codepilot-demo",
  owner: "codepilot-demo",
  repo: "demo-app",
} as const;

const BASE_SHA = "1f0c3a9e5b7d2c4a6e8f0b1d3c5e7a9b2d4f6a8c";
const PLANNING_MODEL = "claude-opus-5-5";
/** USD per million tokens, matching MODEL_PRICING for the demo model. */
const PRICE = { input: 4, output: 20 };

export interface DemoSummary {
  userId: string;
  repositoryId: string;
  tasks: Array<{ id: string; status: TaskStatus; description: string }>;
}

const HOUR = 3_600_000;

const PLAN: ImplementationPlan = {
  summary: "Validate the email address on the sign-up form before it is submitted, and show an inline error.",
  assumptions: ["The form lives in src/signup/form.ts", "Server-side validation already exists and stays unchanged"],
  affectedFiles: [
    { path: "src/signup/form.ts", change: "modify", reason: "Check the address before submitting" },
    { path: "src/signup/validate-email.ts", change: "create", reason: "A small, testable validation helper" },
    { path: "src/signup/validate-email.test.ts", change: "create", reason: "Cover valid and invalid addresses" },
  ],
  implementationSteps: [
    "Add validateEmail(value) returning an error message or null",
    "Call it from the submit handler and render the message next to the field",
    "Add unit tests for common valid and invalid addresses",
  ],
  testPlan: ["npm test covers validate-email.test.ts", "Existing form tests still pass"],
  risks: ["Overly strict validation could reject unusual but valid addresses"],
};

const DIFF = `diff --git a/src/signup/form.ts b/src/signup/form.ts
index 3b18e51..8c2f0d4 100644
--- a/src/signup/form.ts
+++ b/src/signup/form.ts
@@ -1,9 +1,15 @@
 import { submitSignup } from "./api";
+import { validateEmail } from "./validate-email";

 export async function onSubmit(form: HTMLFormElement): Promise<void> {
   const email = String(new FormData(form).get("email") ?? "");
+  const error = validateEmail(email);
+  if (error) {
+    form.querySelector("#email-error")!.textContent = error;
+    return;
+  }
   await submitSignup({ email });
 }
diff --git a/src/signup/validate-email.ts b/src/signup/validate-email.ts
new file mode 100644
index 0000000..5d1c2e7
--- /dev/null
+++ b/src/signup/validate-email.ts
@@ -0,0 +1,6 @@
+const EMAIL = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
+
+export function validateEmail(value: string): string | null {
+  if (!value.trim()) return "Enter your email address";
+  return EMAIL.test(value.trim()) ? null : "Enter a valid email address";
+}
`;

const FILES = [
  { path: "src/signup/form.ts", change: "modify", additions: 6, deletions: 0 },
  { path: "src/signup/validate-email.ts", change: "create", additions: 6, deletions: 0 },
];

const sha = (seed: string) => createHash("sha1").update(seed).digest("hex");
const cost = (input: number, output: number) => new Prisma.Decimal(((input * PRICE.input + output * PRICE.output) / 1_000_000).toFixed(6));

/** Removes previous demo rows. Deleting the installation cascades to the repository and its tasks. */
export async function removeDemoData(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction([
    prisma.githubInstallation.deleteMany({ where: { installationId: DEMO.installationId } }),
    prisma.user.deleteMany({ where: { githubId: DEMO.userGithubId } }),
  ]);
}

/** Replaces the demo data with a fresh copy, timed relative to `now`. */
export async function seedDemoData(prisma: PrismaClient, now = new Date()): Promise<DemoSummary> {
  const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * HOUR);

  return prisma.$transaction(async (tx) => {
    await tx.githubInstallation.deleteMany({ where: { installationId: DEMO.installationId } });
    await tx.user.deleteMany({ where: { githubId: DEMO.userGithubId } });

    const user = await tx.user.create({
      data: { githubId: DEMO.userGithubId, githubLogin: DEMO.login, name: "Demo User (sample data)" },
    });
    const installation = await tx.githubInstallation.create({ data: { installationId: DEMO.installationId, accountLogin: DEMO.owner } });
    const repository = await tx.repository.create({
      data: {
        installationId: installation.id,
        githubRepoId: DEMO.repoGithubId,
        owner: DEMO.owner,
        name: DEMO.repo,
        defaultBranch: "main",
        isPrivate: true,
        enabled: true,
      },
    });
    await tx.repositoryAccess.create({ data: { userId: user.id, repositoryId: repository.id, permission: "ADMIN" } });
    await tx.repositorySettings.create({
      data: {
        repositoryId: repository.id,
        installCommand: { id: "install", executable: "npm", args: ["ci", "--ignore-scripts"], timeoutMs: 300_000 },
        checks: [
          { id: "test", kind: "test", executable: "npm", args: ["test"], timeoutMs: 600_000 },
          { id: "lint", kind: "lint", executable: "npm", args: ["run", "lint"], timeoutMs: 300_000 },
        ],
        updatedById: user.id,
        updatedAt: at(72),
      },
    });

    const issue = await tx.issue.create({
      data: { repositoryId: repository.id, githubIssueNumber: 42, title: "[demo] Sign-up accepts invalid email addresses" },
    });

    const tasks: DemoSummary["tasks"] = [];
    let branchCounter = 0;

    /** A task with its creation event and status trail. */
    async function task(description: string, status: TaskStatus, trail: TaskStatus[], createdHoursAgo: number, extra: Partial<Prisma.AgentTaskUncheckedCreateInput> = {}) {
      const created = await tx.agentTask.create({
        data: {
          repositoryId: repository.id,
          requestedById: user.id,
          description: `[demo] ${description}`,
          status,
          baseSha: trail.includes("PLANNING") ? BASE_SHA : null,
          createdAt: at(createdHoursAgo),
          startedAt: trail.length > 1 ? at(createdHoursAgo - 0.01) : null,
          ...extra,
        },
      });
      const events: Prisma.TaskEventCreateManyInput[] = [
        { taskId: created.id, eventType: "task_created", toStatus: "QUEUED", payload: {}, createdAt: at(createdHoursAgo) },
      ];
      trail.forEach((to, i) => {
        const from = i === 0 ? "QUEUED" : trail[i - 1];
        events.push({ taskId: created.id, eventType: "status_changed", fromStatus: from, toStatus: to, payload: {}, createdAt: at(createdHoursAgo - 0.02 * (i + 1)) });
      });
      await tx.taskEvent.createMany({ data: events });
      tasks.push({ id: created.id, status, description: created.description ?? "" });
      return created;
    }

    /** One successful model call, with the usage record the dashboard and usage page read. */
    async function run(taskId: string, attemptNumber: number, stage: TaskStatus, input: number, output: number, hoursAgo: number) {
      const created = await tx.agentRun.create({
        data: {
          taskId,
          attemptNumber,
          stage,
          model: PLANNING_MODEL,
          status: "SUCCEEDED",
          tokenUsage: { inputTokens: input, outputTokens: output, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
          startedAt: at(hoursAgo),
          completedAt: at(hoursAgo - 0.01),
        },
      });
      await tx.usageRecord.create({
        data: { userId: user.id, taskId, runId: created.id, provider: "anthropic", model: PLANNING_MODEL, inputTokens: input, outputTokens: output, estimatedCost: cost(input, output), createdAt: at(hoursAgo) },
      });
      return created;
    }

    async function plan(taskId: string, runId: string, approved: boolean, hoursAgo: number) {
      return tx.implementationPlan.create({
        data: {
          taskId,
          version: 1,
          planJson: PLAN,
          status: approved ? "APPROVED" : "PROPOSED",
          runId,
          model: PLANNING_MODEL,
          reviewedById: approved ? user.id : null,
          reviewedAt: approved ? at(hoursAgo - 0.1) : null,
          approvedAt: approved ? at(hoursAgo - 0.1) : null,
          createdAt: at(hoursAgo),
        },
      });
    }

    async function patch(taskId: string, planId: string, runId: string, version: number, status: "VERIFIED" | "REJECTED" | "SUBMITTED", branchName: string, hoursAgo: number) {
      return tx.patch.create({
        data: {
          taskId,
          version,
          planId,
          runId,
          baseSha: BASE_SHA,
          branchName,
          commitSha: sha(`${taskId}-commit-${version}`),
          treeSha: sha(`${taskId}-tree-${version}`),
          summary: "Validates the email address before submitting the sign-up form.",
          commitMessage: "fix(signup): validate the email address before submitting",
          model: PLANNING_MODEL,
          patchContent: DIFF,
          diffHash: createHash("sha256").update(DIFF).digest("hex"),
          files: FILES,
          unchangedPlanFiles: version === 1 ? ["src/signup/validate-email.test.ts"] : [],
          additions: 12,
          deletions: 0,
          status,
          createdAt: at(hoursAgo),
        },
      });
    }

    async function checks(taskId: string, patchId: string, passed: boolean, hoursAgo: number) {
      await tx.testRun.create({
        data: {
          taskId,
          patchId,
          runnerImage: "codepilot/sandbox-node:22",
          status: passed ? "PASSED" : "FAILED",
          exitCode: passed ? 0 : 1,
          startedAt: at(hoursAgo),
          completedAt: at(hoursAgo - 0.05),
          results: {
            create: [
              { position: 0, profileId: "install", kind: "install", command: "npm ci --ignore-scripts", status: "PASSED", exitCode: 0, outputSummary: "added 214 packages in 9s", durationMs: 9_120 },
              passed
                ? { position: 1, profileId: "test", kind: "test", command: "npm test", status: "PASSED", exitCode: 0, outputSummary: "Tests: 18 passed, 18 total", durationMs: 4_310 }
                : {
                    position: 1,
                    profileId: "test",
                    kind: "test",
                    command: "npm test",
                    status: "FAILED",
                    exitCode: 1,
                    outputSummary: "FAIL src/signup/form.test.ts\n  x shows an error for an empty address\n    Expected: \"Enter your email address\"\n    Received: null\nTests: 1 failed, 17 passed, 18 total",
                    durationMs: 4_870,
                  },
              ...(passed ? [{ position: 2, profileId: "lint", kind: "lint", command: "npm run lint", status: "PASSED" as const, exitCode: 0, outputSummary: "No problems found", durationMs: 2_040 }] : []),
            ],
          },
        },
      });
    }

    const branch = () => `codepilot/demo-${++branchCounter}`;

    // 1. Waiting for a human to approve the plan.
    const awaiting = await task("Validate email addresses on the sign-up form", "AWAITING_PLAN_APPROVAL", ["ANALYZING", "PLANNING", "AWAITING_PLAN_APPROVAL"], 2, { issueId: issue.id });
    const awaitingRun = await run(awaiting.id, 1, "PLANNING", 18_400, 2_150, 1.9);
    await plan(awaiting.id, awaitingRun.id, false, 1.9);

    // 2. Checks failed once, the repair passed: ready for review with two patch versions.
    const reviewBranch = branch();
    const review = await task("Show an inline error when the email address is invalid", "READY_FOR_REVIEW", ["ANALYZING", "PLANNING", "AWAITING_PLAN_APPROVAL", "GENERATING_PATCH", "RUNNING_CHECKS", "REPAIRING", "RUNNING_CHECKS", "READY_FOR_REVIEW"], 6, { branchName: reviewBranch, completedAt: at(5) });
    const reviewPlanRun = await run(review.id, 1, "PLANNING", 17_900, 2_300, 5.9);
    const reviewPlan = await plan(review.id, reviewPlanRun.id, true, 5.9);
    const reviewPatchRun = await run(review.id, 2, "GENERATING_PATCH", 24_600, 3_900, 5.7);
    const firstPatch = await patch(review.id, reviewPlan.id, reviewPatchRun.id, 1, "REJECTED", reviewBranch, 5.7);
    await checks(review.id, firstPatch.id, false, 5.6);
    const repairRun = await run(review.id, 3, "REPAIRING", 26_100, 2_700, 5.4);
    const secondPatch = await patch(review.id, reviewPlan.id, repairRun.id, 2, "VERIFIED", reviewBranch, 5.4);
    await checks(review.id, secondPatch.id, true, 5.3);

    // 3. A draft pull request was opened.
    const prBranch = branch();
    const opened = await task("Trim whitespace around the email address before validating", "PR_OPENED", ["ANALYZING", "PLANNING", "AWAITING_PLAN_APPROVAL", "GENERATING_PATCH", "RUNNING_CHECKS", "READY_FOR_REVIEW", "OPENING_PR", "PR_OPENED"], 26, { branchName: prBranch, completedAt: at(24) });
    const openedPlanRun = await run(opened.id, 1, "PLANNING", 16_800, 1_950, 25.9);
    const openedPlan = await plan(opened.id, openedPlanRun.id, true, 25.9);
    const openedPatchRun = await run(opened.id, 2, "GENERATING_PATCH", 23_000, 3_600, 25.5);
    const submitted = await patch(opened.id, openedPlan.id, openedPatchRun.id, 1, "SUBMITTED", prBranch, 25.5);
    await checks(opened.id, submitted.id, true, 25.4);
    await tx.pullRequest.create({
      data: {
        taskId: opened.id,
        repositoryId: repository.id,
        patchId: submitted.id,
        githubPrNumber: 7,
        // Demo link: the codepilot-demo account is a placeholder, not a real repository.
        githubPrUrl: `https://github.com/${DEMO.owner}/${DEMO.repo}/pull/7`,
        headSha: submitted.commitSha,
        branchName: prBranch,
        baseBranch: "main",
        status: "DRAFT",
        lastSyncedAt: at(24),
        createdAt: at(24),
      },
    });

    // 4. Checks failed with no repairs left: failed.
    const failedBranch = branch();
    const failed = await task("Reject disposable email domains at sign-up", "FAILED", ["ANALYZING", "PLANNING", "AWAITING_PLAN_APPROVAL", "GENERATING_PATCH", "RUNNING_CHECKS", "FAILED"], 50, {
      branchName: failedBranch,
      failureReason: "Checks failed and no repair attempts are left: test exited with code 1",
      completedAt: at(49),
    });
    const failedPlanRun = await run(failed.id, 1, "PLANNING", 15_200, 1_800, 49.9);
    const failedPlan = await plan(failed.id, failedPlanRun.id, true, 49.9);
    const failedPatchRun = await run(failed.id, 2, "GENERATING_PATCH", 21_700, 3_100, 49.6);
    const failedPatch = await patch(failed.id, failedPlan.id, failedPatchRun.id, 1, "REJECTED", failedBranch, 49.6);
    await checks(failed.id, failedPatch.id, false, 49.5);

    // 5. Queued (no worker job exists for it, so it stays queued) and 6. cancelled by the user.
    await task("Add a 'resend confirmation email' link", "QUEUED", [], 0.2);
    await task("Rename the sign-up module to registration", "CANCELLED", ["ANALYZING", "CANCELLED"], 80, { completedAt: at(79.9) });

    return { userId: user.id, repositoryId: repository.id, tasks };
  });
}
