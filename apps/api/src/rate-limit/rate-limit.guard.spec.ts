import type { ExecutionContext } from "@nestjs/common";
import { HttpException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { ThrottlerStorage } from "@nestjs/throttler";
import type { Request } from "express";
import type { SessionService } from "../auth/session.service";
import { loadConfig } from "../config";
import { RATE_LIMIT_POLICY } from "./rate-limit.decorator";
import { RateLimitGuard, rateLimitTracker } from "./rate-limit.guard";
import { RateLimitStoreUnavailableError } from "./redis-throttler.storage";

const USER_ID = "8b1f6a4e-2f0e-4a51-9a39-1f1f2b8f5c11";

function sessions(valid: Record<string, string> = {}) {
  const resolve = jest.fn(async (token: string) => (valid[token] ? { sessionId: "s", user: { id: valid[token], githubLogin: "alice" } } : null));
  return { service: { resolve } as unknown as SessionService, resolve };
}

const req = (ip: string, cookie?: string) => ({ ip, headers: cookie ? { cookie } : {} }) as unknown as Request;

describe("rateLimitTracker", () => {
  it("keys a signed-in request by user, whatever its IP", async () => {
    const { service } = sessions({ good: USER_ID });
    expect(await rateLimitTracker(req("10.0.0.1", "cp_session=good"), service)).toBe(`user:${USER_ID}`);
    expect(await rateLimitTracker(req("10.0.0.2", "cp_session=good"), service)).toBe(`user:${USER_ID}`);
  });

  it("keys anonymous requests and invalid cookies by client IP, grouping IPv6 by /64", async () => {
    const { service } = sessions();
    expect(await rateLimitTracker(req("203.0.113.9"), service)).toBe("ip:203.0.113.9");
    expect(await rateLimitTracker(req("203.0.113.9", "cp_session=forged"), service)).toBe("ip:203.0.113.9");
    const a = await rateLimitTracker(req("2001:db8:1:2::a"), service);
    expect(await rateLimitTracker(req("2001:db8:1:2:ffff::b"), service)).toBe(a);
    expect(await rateLimitTracker(req("2001:db8:1:3::a"), service)).not.toBe(a);
  });

  it("looks the session up once per request, sharing it with SessionGuard", async () => {
    const { service, resolve } = sessions({ good: USER_ID });
    const request = req("10.0.0.1", "cp_session=good");
    await rateLimitTracker(request, service);
    await rateLimitTracker(request, service);
    expect(resolve).toHaveBeenCalledTimes(1);
  });
});

describe("RateLimitGuard", () => {
  const env = { DATABASE_URL: "postgresql://u:p@localhost:5432/db", REDIS_URL: "redis://localhost:6379", RATE_LIMIT_AUTH: "2", RATE_LIMIT_DEFAULT: "5" };

  async function guardWith(increment: ThrottlerStorage["increment"], overrides: Record<string, string> = {}) {
    const config = loadConfig({ ...env, ...overrides });
    const storage = { increment: jest.fn(increment) };
    const guard = new RateLimitGuard({ throttlers: [{ name: "default", ttl: 60_000, limit: 5 }] }, storage, new Reflector(), sessions().service, config);
    await guard.onModuleInit();
    return { guard, storage };
  }

  function context(policy?: string) {
    const handler = () => undefined;
    if (policy) Reflect.defineMetadata(RATE_LIMIT_POLICY, policy, handler);
    const res = { header: jest.fn() };
    const ctx = {
      getHandler: () => handler,
      getClass: () => class Controller {},
      switchToHttp: () => ({ getRequest: () => req("198.51.100.7"), getResponse: () => res }),
    } as unknown as ExecutionContext;
    return { ctx, res };
  }

  const record = (totalHits: number, limit: number) => ({ totalHits, timeToExpire: 30, isBlocked: totalHits > limit, timeToBlockExpire: totalHits > limit ? 30 : 0 });

  it("uses the route policy's limit and a counter per policy and client", async () => {
    const { guard, storage } = await guardWith(async (_key, _ttl, limit) => record(1, limit));
    await expect(guard.canActivate(context("auth").ctx)).resolves.toBe(true);
    expect(storage.increment).toHaveBeenCalledWith("auth:ip:198.51.100.7", 60_000, 2, 60_000, "default");
    await guard.canActivate(context().ctx);
    expect(storage.increment).toHaveBeenLastCalledWith("default:ip:198.51.100.7", 60_000, 5, 60_000, "default");
  });

  it("refuses with 429, Retry-After, and a readable message once blocked", async () => {
    const { guard } = await guardWith(async (_key, _ttl, limit) => record(limit + 1, limit));
    const { ctx, res } = context("auth");
    const refusal = guard.canActivate(ctx);
    await expect(refusal).rejects.toBeInstanceOf(HttpException);
    await refusal.catch((err: HttpException) => {
      expect(err.getStatus()).toBe(429);
      expect(err.message).toBe("Too many requests. Try again in 30 seconds.");
    });
    expect(res.header).toHaveBeenCalledWith("Retry-After", 30);
  });

  it("fails open when the counter store is unavailable", async () => {
    const { guard } = await guardWith(async () => {
      throw new RateLimitStoreUnavailableError(new Error("connection is reconnecting"));
    });
    await expect(guard.canActivate(context("auth").ctx)).resolves.toBe(true);
    await expect(guard.canActivate(context().ctx)).resolves.toBe(true);
  });

  it("does not swallow other errors", async () => {
    const { guard } = await guardWith(async () => {
      throw new Error("bug");
    });
    await expect(guard.canActivate(context().ctx)).rejects.toThrow("bug");
  });

  it("is skipped entirely when disabled", async () => {
    const { guard, storage } = await guardWith(async (_key, _ttl, limit) => record(1, limit), { RATE_LIMIT_ENABLED: "false" });
    await expect(guard.canActivate(context("auth").ctx)).resolves.toBe(true);
    expect(storage.increment).not.toHaveBeenCalled();
  });
});
