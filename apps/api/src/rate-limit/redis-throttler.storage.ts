import type { ThrottlerStorage } from "@nestjs/throttler";
import type Redis from "ioredis";

/** The package does not export this type from its entry point. */
type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage["increment"]>>;

/** Redis keys of the rate-limit counters start with this. */
export const RATE_LIMIT_KEY_PREFIX = "codepilot:ratelimit:";

/** A counter call slower than this counts as Redis being down; the request is then allowed. */
export const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;

/**
 * Increments the window's counter and starts its expiry on the first hit, in
 * one atomic step. A counter left without an expiry (it should not happen) is
 * given one, so a key can never block forever. Returns [hits, ms to expiry].
 */
const INCREMENT_SCRIPT = `
local hits = redis.call("INCR", KEYS[1])
if hits == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { hits, ttl }
`;

/** Raised when the counter store cannot answer; the guard then lets the request through. */
export class RateLimitStoreUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`Rate-limit store unavailable: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "RateLimitStoreUnavailableError";
  }
}

/** Connection states in which a command would only be queued until Redis comes back. */
const DISCONNECTED = new Set(["reconnecting", "close", "end"]);

/**
 * Fixed-window counters for @nestjs/throttler on the API's existing Redis
 * connection. A key is blocked for the rest of its window once it has more
 * hits than the limit; `blockDuration` is therefore the window itself.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(
    private readonly redis: Redis,
    private readonly timeoutMs = RATE_LIMIT_REDIS_TIMEOUT_MS,
  ) {}

  async increment(key: string, ttl: number, limit: number): Promise<ThrottlerStorageRecord> {
    // The shared connection queues commands while disconnected (maxRetriesPerRequest: null,
    // which BullMQ requires); fail fast instead of piling requests up behind it.
    if (DISCONNECTED.has(this.redis.status)) throw new RateLimitStoreUnavailableError(`connection is ${this.redis.status}`);

    const windowMs = Math.max(1, Math.round(ttl));
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${this.timeoutMs} ms`)), this.timeoutMs);
    });
    try {
      const [hits, ttlMs] = (await Promise.race([this.redis.eval(INCREMENT_SCRIPT, 1, RATE_LIMIT_KEY_PREFIX + key, windowMs), timeout])) as [number, number];
      const secondsLeft = Math.max(1, Math.ceil(Number(ttlMs) / 1000));
      const isBlocked = Number(hits) > limit;
      return { totalHits: Number(hits), timeToExpire: secondsLeft, isBlocked, timeToBlockExpire: isBlocked ? secondsLeft : 0 };
    } catch (err) {
      throw new RateLimitStoreUnavailableError(err);
    } finally {
      clearTimeout(timer);
    }
  }
}
