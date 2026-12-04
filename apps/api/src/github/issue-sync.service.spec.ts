import { GitHubApiError } from "@codepilot/github";
import { describeSyncError, retryDelayMs } from "./issue-sync.service";

describe("issue import retries", () => {
  it("backs off exponentially from one minute", () => {
    expect([1, 2, 3, 4].map((n) => retryDelayMs(new Error("x"), n))).toEqual([60_000, 240_000, 960_000, 3_840_000]);
  });

  it("waits as long as GitHub asks when rate limited", () => {
    expect(retryDelayMs(new GitHubApiError(403, "GET /repos/a/b/issues", 120), 1)).toBe(120_000);
    expect(retryDelayMs(new GitHubApiError(429, "GET /repos/a/b/issues", 0), 3)).toBe(1_000);
  });

  it("stores reasons without response bodies, tokens, or internal messages", () => {
    expect(describeSyncError(new GitHubApiError(403, "GET /repos/a/b/issues", 30))).toBe("GitHub rate limit reached; the import will be retried");
    expect(describeSyncError(new GitHubApiError(404, "GET /repos/a/b/issues"))).toMatch(/not found/);
    expect(describeSyncError(new GitHubApiError(502, "GET /repos/a/b/issues"))).toBe("GitHub API error (502)");
    expect(describeSyncError(new Error("connect ECONNREFUSED 10.0.0.1:5432 password=hunter2"))).toBe("Unexpected error while importing issues");
  });
});
