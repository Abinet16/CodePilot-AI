import { ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { ThrottlerModuleOptions, ThrottlerRequest } from "@nestjs/throttler";
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard, ThrottlerStorage, normalizeIp } from "@nestjs/throttler";
import type { Logger } from "@codepilot/observability";
import type { Request } from "express";
import { resolveRequestSession } from "../auth/session.guard";
import { SessionService } from "../auth/session.service";
import { apiLogger } from "../common/logging";
import { API_CONFIG, ApiConfig } from "../config";
import { RATE_LIMIT_POLICIES, RATE_LIMIT_POLICY, RateLimitPolicy } from "./rate-limit.decorator";
import { RateLimitStoreUnavailableError } from "./redis-throttler.storage";

/** While Redis is down, one warning per this many milliseconds, not one per request. */
const UNAVAILABLE_WARNING_INTERVAL_MS = 60_000;

/** The counter key for a request: the user when signed in, else the client IP. */
export async function rateLimitTracker(req: Request, sessions: SessionService): Promise<string> {
  const session = await resolveRequestSession(req, sessions);
  if (session) return `user:${session.user.id}`;
  // IPv6 clients are grouped by /64, since one host usually holds a whole prefix.
  return `ip:${normalizeIp(req.ip ?? req.socket?.remoteAddress ?? "unknown")}`;
}

/**
 * Global guard limiting requests per user (signed in) or per IP, with the
 * limits of each route's policy read from the API config. When the counter
 * store is unreachable the request is allowed and a warning logged:
 * availability comes before throttling.
 */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  private lastUnavailableWarning = 0;
  private readonly log: Logger = apiLogger();

  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly sessions: SessionService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {
    super(options, storage, reflector);
  }

  protected override async shouldSkip(): Promise<boolean> {
    return !this.config.RATE_LIMIT_ENABLED;
  }

  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return rateLimitTracker(req as unknown as Request, this.sessions);
  }

  protected override async handleRequest(props: ThrottlerRequest): Promise<boolean> {
    const { context } = props;
    const policy = this.policyOf(context);
    const windowMs = this.config.RATE_LIMIT_WINDOW_SECONDS * 1000;
    try {
      return await super.handleRequest({
        ...props,
        limit: this.config[RATE_LIMIT_POLICIES[policy]],
        ttl: windowMs,
        blockDuration: windowMs,
        generateKey: (_ctx, tracker) => `${policy}:${tracker}`,
      });
    } catch (err) {
      if (!(err instanceof RateLimitStoreUnavailableError)) throw err;
      const now = Date.now();
      if (now - this.lastUnavailableWarning >= UNAVAILABLE_WARNING_INTERVAL_MS) {
        this.lastUnavailableWarning = now;
        this.log.warn({ err, policy }, "rate limiting skipped: counter store unavailable, allowing requests");
      }
      return true;
    }
  }

  private policyOf(context: ExecutionContext): RateLimitPolicy {
    return this.reflector.getAllAndOverride<RateLimitPolicy | undefined>(RATE_LIMIT_POLICY, [context.getHandler(), context.getClass()]) ?? "default";
  }

  protected override async getErrorMessage(_context: ExecutionContext, detail: { timeToBlockExpire: number }): Promise<string> {
    return `Too many requests. Try again in ${detail.timeToBlockExpire} seconds.`;
  }
}
