import { SetMetadata } from "@nestjs/common";
import type { ApiConfig } from "../config";

/**
 * Named limits. Routes without one share the `default` counter per user or IP;
 * a route with a policy is counted only against that policy's counter, which
 * all routes of the policy share.
 */
export const RATE_LIMIT_POLICIES = {
  default: "RATE_LIMIT_DEFAULT",
  auth: "RATE_LIMIT_AUTH",
  "task-create": "RATE_LIMIT_TASK_CREATE",
  "task-actions": "RATE_LIMIT_TASK_ACTIONS",
  webhooks: "RATE_LIMIT_WEBHOOKS",
} as const satisfies Record<string, keyof ApiConfig>;

export type RateLimitPolicy = keyof typeof RATE_LIMIT_POLICIES;

export const RATE_LIMIT_POLICY = "codepilot:rateLimitPolicy";

/** Applies a stricter (or, for webhooks, separate) limit from the API config to a route or controller. */
export const RateLimit = (policy: Exclude<RateLimitPolicy, "default">) => SetMetadata(RATE_LIMIT_POLICY, policy);
