import type Redis from "ioredis";
import { RATE_LIMIT_KEY_PREFIX, RateLimitStoreUnavailableError, RedisThrottlerStorage } from "./redis-throttler.storage";

/** A stand-in for the INCR + PEXPIRE script: fixed windows on a fake clock. */
function fakeRedis(status = "ready") {
  const counters = new Map<string, { hits: number; expiresAt: number }>();
  let now = 0;
  const evalFn = jest.fn(async (_script: string, _keys: number, key: string, windowMs: number) => {
    const entry = counters.get(key);
    if (!entry || entry.expiresAt <= now) {
      counters.set(key, { hits: 1, expiresAt: now + windowMs });
      return [1, windowMs];
    }
    entry.hits += 1;
    return [entry.hits, entry.expiresAt - now];
  });
  const redis = { status, eval: evalFn } as unknown as Redis;
  return { redis, evalFn, advance: (ms: number) => (now += ms) };
}

describe("RedisThrottlerStorage", () => {
  it("counts hits per key in a fixed window and blocks once the limit is passed", async () => {
    const { redis, evalFn, advance } = fakeRedis();
    const storage = new RedisThrottlerStorage(redis);
    const hit = () => storage.increment("auth:ip:10.0.0.1", 60_000, 2);

    expect(await hit()).toEqual({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
    expect(await hit()).toMatchObject({ totalHits: 2, isBlocked: false });
    advance(15_500);
    expect(await hit()).toEqual({ totalHits: 3, timeToExpire: 45, isBlocked: true, timeToBlockExpire: 45 });
    expect(evalFn).toHaveBeenCalledWith(expect.stringContaining("INCR"), 1, `${RATE_LIMIT_KEY_PREFIX}auth:ip:10.0.0.1`, 60_000);

    advance(45_000);
    expect(await hit()).toMatchObject({ totalHits: 1, isBlocked: false });
  });

  it("keeps keys apart", async () => {
    const { redis } = fakeRedis();
    const storage = new RedisThrottlerStorage(redis);
    await storage.increment("default:user:a", 60_000, 1);
    expect(await storage.increment("default:user:b", 60_000, 1)).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(await storage.increment("default:user:a", 60_000, 1)).toMatchObject({ totalHits: 2, isBlocked: true });
  });

  it("never reports less than one second left, so Retry-After is never 0", async () => {
    const { redis, advance } = fakeRedis();
    const storage = new RedisThrottlerStorage(redis);
    await storage.increment("k", 1_000, 0);
    advance(999);
    expect(await storage.increment("k", 1_000, 0)).toMatchObject({ timeToExpire: 1, timeToBlockExpire: 1 });
  });

  it.each(["reconnecting", "close", "end"])("fails fast without queuing a command while the connection is %s", async (status) => {
    const { redis, evalFn } = fakeRedis(status);
    await expect(new RedisThrottlerStorage(redis).increment("k", 60_000, 1)).rejects.toBeInstanceOf(RateLimitStoreUnavailableError);
    expect(evalFn).not.toHaveBeenCalled();
  });

  it("reports the store unavailable when Redis errors or does not answer in time", async () => {
    const failing = { status: "ready", eval: jest.fn().mockRejectedValue(new Error("READONLY")) } as unknown as Redis;
    await expect(new RedisThrottlerStorage(failing).increment("k", 60_000, 1)).rejects.toThrow(/READONLY/);

    const hanging = { status: "ready", eval: jest.fn(() => new Promise(() => undefined)) } as unknown as Redis;
    await expect(new RedisThrottlerStorage(hanging, 20).increment("k", 60_000, 1)).rejects.toThrow(/no answer within 20 ms/);
  });
});
