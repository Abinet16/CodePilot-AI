import { z } from "zod";

/** Treats `KEY=` lines in .env as unset rather than as an empty string. */
const optionalString = z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).optional());
const positiveInt = z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().optional());
const booleanFlag = z.preprocess((v) => (v === "" ? undefined : v), z.enum(["true", "false"]).transform((v) => v === "true").optional());

/**
 * Express's trust proxy setting: unset or "false" trusts nobody; a number trusts
 * that many hops; otherwise a comma-separated list of addresses, subnets, or
 * Express's names (loopback, linklocal, uniquelocal). "true" (trust every hop)
 * is refused because it lets any client choose its own IP.
 */
const trustProxy = z
  .preprocess((v) => (v === "" ? undefined : v), z.string().optional())
  .transform((v, ctx): false | number | string[] => {
    if (v === undefined || v === "false" || v === "0") return false;
    if (/^\d+$/.test(v)) return Number(v);
    if (v === "true") {
      ctx.addIssue({ code: "custom", message: 'use a hop count or proxy addresses, not "true" (which trusts any client-supplied X-Forwarded-For)' });
      return z.NEVER;
    }
    return v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  });

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  API_PORT: z.coerce.number().int().positive().default(4000),
  /** Public origin of the dashboard. The API is served under it at /api via the web proxy. */
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(24 * 7),

  GITHUB_APP_ID: optionalString,
  GITHUB_APP_SLUG: optionalString,
  GITHUB_APP_PRIVATE_KEY_PATH: optionalString,
  GITHUB_CLIENT_ID: optionalString,
  GITHUB_CLIENT_SECRET: optionalString,
  GITHUB_WEBHOOK_SECRET: optionalString,

  /**
   * Express "trust proxy": which X-Forwarded-For hops to believe when deriving
   * the client IP (used to key anonymous rate limits). Off by default, so a
   * client cannot pick its own IP; set it only behind proxies that overwrite
   * or append to X-Forwarded-For.
   */
  TRUST_PROXY: trustProxy,
  RATE_LIMIT_ENABLED: booleanFlag.default(true),
  RATE_LIMIT_WINDOW_SECONDS: positiveInt.default(60),
  /** Requests per window per user (signed in) or per IP, on routes without a stricter limit. */
  RATE_LIMIT_DEFAULT: positiveInt.default(300),
  /** GitHub sign-in: GET /auth/github/login and /auth/github/callback, per IP. */
  RATE_LIMIT_AUTH: positiveInt.default(20),
  /** POST /tasks. */
  RATE_LIMIT_TASK_CREATE: positiveInt.default(20),
  /** Plan approve and request-changes, and opening a pull request. */
  RATE_LIMIT_TASK_ACTIONS: positiveInt.default(30),
  /** POST /github/webhooks, per IP. Generous: signatures, not limits, are the control there. */
  RATE_LIMIT_WEBHOOKS: positiveInt.default(600),

  /** Most open issues imported from GitHub per repository when it is enabled (newest updates first). */
  ISSUE_SYNC_MAX_ISSUES: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(1).max(10_000).optional()).default(1000),
  /**
   * How often (seconds) the API looks for issue imports that are pending, due
   * for a retry, or were interrupted. 0 turns the sweep off; imports then run
   * only when requested.
   */
  ISSUE_SYNC_SWEEP_SECONDS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).max(86_400).optional()).default(60),
});

export type ApiConfig = z.infer<typeof EnvSchema>;

export interface GitHubAppSettings {
  appId: string;
  slug: string;
  privateKeyPath: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
}

/** Fails fast at boot with a readable message instead of at first use. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid API environment:\n${issues}`);
  }
  const config = parsed.data;
  if (config.NODE_ENV === "production" && !githubSettings(config)) {
    throw new Error("Invalid API environment:\n  GITHUB_*: all GitHub App settings are required in production");
  }
  return config;
}

/** Returns null when the GitHub App is not configured (allowed outside production). */
export function githubSettings(config: ApiConfig): GitHubAppSettings | null {
  const { GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_PRIVATE_KEY_PATH, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_WEBHOOK_SECRET } =
    config;
  if (
    !GITHUB_APP_ID ||
    !GITHUB_APP_SLUG ||
    !GITHUB_APP_PRIVATE_KEY_PATH ||
    !GITHUB_CLIENT_ID ||
    !GITHUB_CLIENT_SECRET ||
    !GITHUB_WEBHOOK_SECRET
  ) {
    return null;
  }
  return {
    appId: GITHUB_APP_ID,
    slug: GITHUB_APP_SLUG,
    privateKeyPath: GITHUB_APP_PRIVATE_KEY_PATH,
    clientId: GITHUB_CLIENT_ID,
    clientSecret: GITHUB_CLIENT_SECRET,
    webhookSecret: GITHUB_WEBHOOK_SECRET,
  };
}

export const API_CONFIG = Symbol("API_CONFIG");
