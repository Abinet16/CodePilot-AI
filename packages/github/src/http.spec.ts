import { GitHubApiError, nextLink, rateLimitRetryAfter } from "./http";

describe("nextLink", () => {
  it("follows rel=next on the GitHub API", () => {
    const header =
      '<https://api.github.com/user/installations?page=2>; rel="next", <https://api.github.com/user/installations?page=5>; rel="last"';
    expect(nextLink(header)).toBe("https://api.github.com/user/installations?page=2");
  });

  it("stops when there is no next page", () => {
    expect(nextLink(null)).toBeNull();
    expect(nextLink('<https://api.github.com/x?page=1>; rel="prev"')).toBeNull();
  });

  it("refuses to follow a next link to another host, which would leak the bearer token", () => {
    expect(nextLink('<https://evil.example/steal>; rel="next"')).toBeNull();
    expect(nextLink('<https://api.github.com.evil.example/x>; rel="next"')).toBeNull();
  });
});

describe("rateLimitRetryAfter", () => {
  const res = (status: number, headers: Record<string, string>) => ({ status, headers: new Headers(headers) });
  const now = Date.UTC(2026, 11, 4, 12, 0, 0);

  it("reads Retry-After from secondary rate limits", () => {
    expect(rateLimitRetryAfter(res(403, { "retry-after": "30" }), now)).toBe(30);
    expect(rateLimitRetryAfter(res(429, { "retry-after": "5" }), now)).toBe(5);
  });

  it("waits until the reset time when the primary limit is exhausted, capped at an hour", () => {
    const reset = String(now / 1000 + 90);
    expect(rateLimitRetryAfter(res(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }), now)).toBe(90);
    const far = String(now / 1000 + 86_400);
    expect(rateLimitRetryAfter(res(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": far }), now)).toBe(3_600);
  });

  it("treats other refusals as ordinary errors", () => {
    expect(rateLimitRetryAfter(res(403, { "x-ratelimit-remaining": "4999" }), now)).toBeNull();
    expect(rateLimitRetryAfter(res(404, { "retry-after": "30" }), now)).toBeNull();
    expect(rateLimitRetryAfter(res(429, {}), now)).toBe(60);
  });

  it("marks rate-limited errors without exposing headers or bodies", () => {
    const err = new GitHubApiError(403, "GET /repos/acme/app/issues", 30);
    expect(err.rateLimited).toBe(true);
    expect(err.message).toBe("GitHub API GET /repos/acme/app/issues responded 403 (rate limited)");
    expect(new GitHubApiError(404, "GET /x").rateLimited).toBe(false);
  });
});
