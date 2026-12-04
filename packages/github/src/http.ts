export const GITHUB_API_BASE = "https://api.github.com";

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    readonly endpoint: string,
    /**
     * Set when GitHub refused the call for a primary or secondary rate limit:
     * seconds to wait before trying again.
     */
    readonly retryAfterSeconds: number | null = null,
  ) {
    // Deliberately excludes response bodies and headers, which may echo credentials.
    super(`GitHub API ${endpoint} responded ${status}${retryAfterSeconds !== null ? " (rate limited)" : ""}`);
    this.name = "GitHubApiError";
  }

  get rateLimited(): boolean {
    return this.retryAfterSeconds !== null;
  }
}

/** Waits longer than this are capped: the caller retries later rather than sleeping for an hour. */
const MAX_RETRY_AFTER_SECONDS = 3_600;

/**
 * How long GitHub asks the caller to wait, or null when the response is not a
 * rate-limit refusal. Secondary limits send Retry-After; the primary limit
 * sends x-ratelimit-remaining: 0 with the reset time in epoch seconds. Both
 * use 403 or 429.
 */
export function rateLimitRetryAfter(res: Pick<Response, "status" | "headers">, nowMs = Date.now()): number | null {
  if (res.status !== 403 && res.status !== 429) return null;
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter !== null && /^\d+$/.test(retryAfter.trim())) return Math.min(Number(retryAfter.trim()), MAX_RETRY_AFTER_SECONDS);
  if (res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const seconds = Number.isFinite(reset) ? Math.ceil(reset - nowMs / 1000) : 60;
    return Math.min(Math.max(seconds, 1), MAX_RETRY_AFTER_SECONDS);
  }
  // A 429 without headers is still a rate limit; GitHub documents waiting at least a minute.
  return res.status === 429 ? 60 : null;
}

export function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "codepilot-ai",
  };
}

export function nextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const match = linkHeader.split(",").find((part) => /rel="next"/.test(part));
  const url = match?.match(/<([^>]+)>/)?.[1];
  // Only follow links back to the GitHub API, never to an arbitrary host.
  return url?.startsWith(`${GITHUB_API_BASE}/`) ? url : null;
}
