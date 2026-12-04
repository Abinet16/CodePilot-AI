import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import type Redis from "ioredis";
import { API_CONFIG, ApiConfig } from "../config";
import { REDIS } from "../redis/redis.provider";
import { RateLimitGuard } from "./rate-limit.guard";
import { RedisThrottlerStorage } from "./redis-throttler.storage";

/**
 * Rate limiting for every route (health checks opt out with @SkipThrottle).
 * Counters live in the shared Redis, so limits hold across API replicas.
 * Per-route limits come from @RateLimit policies; see RateLimitGuard.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [API_CONFIG, REDIS],
      useFactory: (config: ApiConfig, redis: Redis) => ({
        // One named throttler; RateLimitGuard swaps in each policy's limit.
        throttlers: [{ name: "default", ttl: config.RATE_LIMIT_WINDOW_SECONDS * 1000, limit: config.RATE_LIMIT_DEFAULT }],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: RateLimitGuard }],
})
export class RateLimitModule {}
