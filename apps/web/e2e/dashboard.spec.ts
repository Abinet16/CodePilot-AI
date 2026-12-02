import { expect, test } from "@playwright/test";

const API = "http://localhost:4100";
const PLAN_TASK = "00000000-0000-4000-8000-000000000001";
const REVIEW_TASK = "00000000-0000-4000-8000-000000000002";
const REPO_ID = "11111111-1111-4111-8111-111111111111";

test.beforeEach(async ({ request }) => {
  await request.post(`${API}/__reset`);
});

test("the dashboard shows the review queue, counts, and navigation", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");

  const review = page.getByRole("link", { name: /waiting for review/ });
  await expect(review).toContainText("2");
  const queue = page.getByRole("region", { name: "Waiting for you" });
  await expect(queue.getByRole("link", { name: "Fix totalPages rounding" })).toBeVisible();
  await expect(queue.getByRole("link", { name: "Repair pagination after a failing check" })).toBeVisible();
  // Every row renders its cells, including tasks that also appear in the queue above.
  const recent = page.getByRole("region", { name: "Recent tasks" });
  await expect(recent.locator('a[href^="/tasks/"]')).toHaveCount(10);
  await expect(recent.getByRole("link", { name: "acme/shop" })).toHaveCount(10);

  await review.click();
  await expect(page).toHaveURL(/\/tasks\?group=review$/);
  await expect(page.getByRole("link", { name: "Tasks", exact: true })).toHaveAttribute("aria-current", "page");
});

test("the task list filters by status and pages through older tasks", async ({ page }) => {
  await page.goto("/tasks");
  await expect(page.getByRole("row")).toHaveCount(26); // header + 25
  await page.getByRole("link", { name: "Older tasks →" }).click();
  await expect(page).toHaveURL(/cursor=page25/);
  await expect(page.getByRole("link", { name: /^Older task / }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Older tasks →" })).toHaveCount(0);

  await page.getByRole("link", { name: "Failed" }).click();
  await expect(page).toHaveURL(/group=failed/);
  await expect(page.getByRole("link", { name: "Rewrite the build system" })).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(2);
});

test("a reviewer approves the plan and the task moves on", async ({ page, request }) => {
  await page.goto(`/tasks/${PLAN_TASK}`);
  const progress = page.getByRole("group", { name: "Task progress" });
  await expect(progress.locator("[data-state='current']")).toContainText("Plan review");
  await expect(page.getByText("Use Math.ceil instead of Math.floor")).toBeVisible();

  await page.getByRole("button", { name: "Approve plan v1" }).click();
  await expect(progress.locator("[data-state='current']")).toContainText("Patch");
  await expect(page.getByText("awaiting plan approval → generating patch")).toBeVisible();

  const posts = await (await request.get(`${API}/__posts`)).json();
  expect(posts).toEqual([{ path: `/api/tasks/${PLAN_TASK}/plan/approve`, body: { version: 1 } }]);
});

test("the task page shows the repair history, versioned diffs, checks, and log", async ({ page }) => {
  await page.goto(`/tasks/${REVIEW_TASK}`);
  const progress = page.getByRole("group", { name: "Task progress" });

  // Progress: checks ran twice, the repair happened, the plan review was not skipped.
  await expect(progress.locator("[data-state='current']")).toContainText("Review");
  await expect(progress.locator("[data-state]", { hasText: "Checks" })).toContainText("2×");
  await expect(progress.locator("[data-state]", { hasText: "Repair" })).toHaveAttribute("data-state", "done");

  // The latest patch's diff, per file, with line numbers; model text renders as text, never as HTML.
  const patch = page.locator("#patch");
  await expect(patch.getByRole("link", { name: /v2/ })).toHaveAttribute("aria-current", "page");
  await expect(patch.locator(".diff-file-box")).toHaveCount(2);
  await expect(patch.locator("tr.add", { hasText: "Math.ceil" })).toBeVisible();
  await expect(patch.getByText("<script>window.__xss = true</script> must render as text")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __xss?: boolean }).__xss)).toBeUndefined();

  // The first version is one click away.
  await patch.getByRole("link", { name: /v1/ }).click();
  await expect(page).toHaveURL(/patch=1/);
  await expect(page.locator("#patch tr.add", { hasText: "Math.round" })).toBeVisible();

  await expect(page.locator("#checks")).toContainText("expected 4, received 3");
  await expect(page.locator("#log")).toContainText("Patch attempt 1 rejected by validation");
  await expect(page.locator("#model-calls")).toContainText("the find text does not occur in the file");
});

test("opening a draft PR names the verified patch version", async ({ page, request }) => {
  await page.goto(`/tasks/${REVIEW_TASK}`);
  await page.getByRole("button", { name: "Open draft PR for patch v2" }).click();
  await expect(page.getByText("Pushing the branch and opening the draft pull request…")).toBeVisible();
  const posts = await (await request.get(`${API}/__posts`)).json();
  expect(posts).toEqual([{ path: `/api/tasks/${REVIEW_TASK}/pull-request`, body: { patchVersion: 2 } }]);
});

test("the repository page links to its tasks and checks", async ({ page }) => {
  await page.goto(`/repositories/${REPO_ID}`);
  await expect(page.getByRole("heading", { level: 1, name: "acme/shop" })).toBeVisible();
  await expect(page.getByText("128 indexed")).toBeVisible();
  await expect(page.getByRole("link", { name: "View checks →" })).toHaveAttribute("href", `/repositories/${REPO_ID}/checks`);
  await page.getByRole("link", { name: /waiting for review/ }).click();
  await expect(page).toHaveURL(new RegExp(`repositoryId=${REPO_ID}&group=review`));
});

test("the usage page charts tokens for a free provider and switches windows", async ({ page }) => {
  await page.goto("/usage");
  await expect(page.getByRole("heading", { name: "Tokens per day" })).toBeVisible();
  const bars = page.getByRole("img", { name: /per day/ }).locator(":scope > div");
  await expect(bars).toHaveCount(30);
  await expect(page.getByRole("cell", { name: "ollama" })).toBeVisible();
  await page.getByRole("link", { name: "Last 7 days" }).click();
  await expect(bars).toHaveCount(7);
});

test("unknown tasks show the not-found page", async ({ page }) => {
  const response = await page.goto("/tasks/00000000-0000-4000-8000-999999999999");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
});

test("the server renders the reader's colour scheme, so there is no flash of the wrong theme", async ({ browser }) => {
  // Without JavaScript, only the server's HTML and CSS decide the colours.
  for (const [colorScheme, layout, surface] of [
    ["dark", "rgb(0, 0, 0)", "rgb(20, 20, 20)"],
    ["light", "rgb(245, 245, 245)", "rgb(255, 255, 255)"],
  ] as const) {
    const context = await browser.newContext({ javaScriptEnabled: false, colorScheme });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.locator("body")).toHaveCSS("background-color", layout);
    await expect(page.getByRole("region", { name: "Waiting for you" })).toHaveCSS("background-color", surface);
    await context.close();
  }
});

test("navigation and filter tabs work from the keyboard", async ({ page }) => {
  await page.goto("/usage");
  await expect(page.getByRole("link", { name: "Usage" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Tasks", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole("link", { name: "Tasks", exact: true })).toHaveAttribute("aria-current", "page");

  // Arrow keys move between status tabs; Enter follows the focused one.
  await page.getByRole("tab", { name: "All" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/group=review/);
  await expect(page.getByRole("link", { name: "Needs review" })).toHaveAttribute("aria-current", "page");
});

test("pages fit a phone screen without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  for (const path of ["/", "/tasks", "/tasks/new", `/tasks/${REVIEW_TASK}`, "/repositories", `/repositories/${REPO_ID}`, `/repositories/${REPO_ID}/checks`, "/usage"]) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test("a task starts from an issue picked in the form", async ({ page, request }) => {
  await page.goto("/tasks/new");
  const start = page.getByRole("button", { name: "Start task" });
  await expect(start).toBeDisabled();
  // antd's Select from the keyboard: open, move to the issue, choose it.
  await page.getByRole("combobox", { name: "Issue" }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(start).toBeEnabled();
  await start.click();
  await expect(page).toHaveURL(new RegExp("/tasks/00000000-0000-4000-8000-000000000099$"));
  await expect(page.getByRole("heading", { level: 1, name: "Started from the form" })).toBeVisible();
  const posts = await (await request.get(`${API}/__posts`)).json();
  expect(posts).toEqual([{ path: "/api/tasks", body: { repositoryId: REPO_ID, issueId: "issue-7" } }]);
});

test("a maintainer saves checks from the detected suggestion", async ({ page, request }) => {
  await page.goto(`/repositories/${REPO_ID}/checks`);
  await expect(page.getByText("No checks are configured yet")).toBeVisible();
  await page.getByRole("button", { name: "Use detected checks" }).click();
  await expect(page.getByLabel("Command", { exact: true })).toHaveValue("pnpm run test");
  await page.getByLabel("Timeout in minutes", { exact: true }).fill("5");
  await page.getByRole("combobox", { name: "Check kind" }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Save checks" }).click();
  await expect(page.getByText("Saved. New verifications use these checks.")).toBeVisible();
  const posts = await (await request.get(`${API}/__posts`)).json();
  expect(posts).toEqual([
    {
      path: `/api/repositories/${REPO_ID}/checks`,
      body: { install: null, checks: [{ id: "test", kind: "lint", executable: "pnpm", args: ["run", "test"], timeoutMs: 300_000 }] },
    },
  ]);
});
