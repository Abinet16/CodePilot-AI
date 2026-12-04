import { randomInt } from "node:crypto";
import type { ApiError, TaskJobKey } from "@codepilot/contracts";
import { isApiError } from "@codepilot/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import Redis from "ioredis";
import request from "supertest";
import type TestAgent from "supertest/lib/agent";
import { AppModule } from "../src/app.module";
import { API_CONFIG, loadConfig } from "../src/config";
import { GITHUB_API } from "../src/github/github.client";
import { configureApp } from "../src/main";
import { REDIS } from "../src/redis/redis.provider";
import { TaskQueue } from "../src/tasks/task-queue";
import { FakeGitHub } from "./fake-github";

Object.assign(process.env, {
  NODE_ENV: "test",
  WEB_ORIGIN: "http://localhost:3000",
  GITHUB_APP_ID: "1",
  GITHUB_APP_SLUG: "codepilot-test",
  GITHUB_APP_PRIVATE_KEY_PATH: "/not/read/because/github/is/faked",
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  GITHUB_WEBHOOK_SECRET: "rate-limit-webhook-secret",
});

const base = Date.now() * 1000 + 800;

/**
 * Small limits on this suite's own app. The test client sits on loopback, the
 * trusted proxy here, so X-Forwarded-For gives each test its own client IP;
 * random addresses keep reruns within one window apart.
 */
const LIMITS = {
  TRUST_PROXY: "loopback",
  RATE_LIMIT_WINDOW_SECONDS: "60",
  RATE_LIMIT_DEFAULT: "5",
  RATE_LIMIT_AUTH: "3",
  RATE_LIMIT_TASK_CREATE: "2",
  RATE_LIMIT_TASK_ACTIONS: "2",
  RATE_LIMIT_WEBHOOKS: "600",
};

const freshIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

class FakeTaskQueue {
  async enqueue(_taskId: string, _key?: TaskJobKey): Promise<void> {}
  async remove(_taskId: string, _keys: TaskJobKey[]): Promise<void> {}
}

async function createApp(overrides: { redis?: Redis; limits?: Record<string, string> } = {}): Promise<NestExpressApplication> {
  const github = new FakeGitHub();
  for (const name of ["a", "b"]) {
    github.accounts.set(`r-${name}`, { user: { id: base + name.charCodeAt(0), login: `r-${name}-${base}`, name: null, email: null, avatar_url: null }, installations: [] });
  }
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GITHUB_API)
    .useValue(github)
    .overrideProvider(TaskQueue)
    .useValue(new FakeTaskQueue())
    .overrideProvider(API_CONFIG)
    .useValue(loadConfig({ ...process.env, ...LIMITS, ...overrides.limits }));
  if (overrides.redis) builder = builder.overrideProvider(REDIS).useValue(overrides.redis);
  const app = (await builder.compile()).createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
  configureApp(app);
  await app.init();
  return app;
}

describe("rate limiting (Redis)", () => {
  let app: NestExpressApplication;

  async function login(code: string): Promise<TestAgent> {
    const ip = freshIp();
    const agent = request.agent(app.getHttpServer());
    const start = await agent.get("/api/auth/github/login").set("X-Forwarded-For", ip).expect(302);
    const state = new URL(start.headers.location as string).searchParams.get("state");
    await agent.get(`/api/auth/github/callback?code=${code}&state=${state}`).set("X-Forwarded-For", ip).expect(302);
    return agent;
  }

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("limits sign-in per IP: 429 with Retry-After and the error envelope once the limit is spent", async () => {
    const ip = freshIp();
    const server = app.getHttpServer();
    for (let i = 0; i < 3; i++) {
      const ok = await request(server).get("/api/auth/github/login").set("X-Forwarded-For", ip).expect(302);
      expect(ok.headers["x-ratelimit-limit"]).toBe("3");
      expect(ok.headers["x-ratelimit-remaining"]).toBe(String(2 - i));
    }
    const limited = await request(server).get("/api/auth/github/login").set("X-Forwarded-For", ip).expect(429);
    const retryAfter = Number(limited.headers["retry-after"]);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(isApiError(limited.body)).toBe(true);
    expect(limited.body as ApiError).toEqual({
      statusCode: 429,
      error: "Too Many Requests",
      message: `Too many requests. Try again in ${retryAfter} seconds.`,
      requestId: limited.headers["x-request-id"],
    });
    // The callback shares the sign-in limit; another client IP does not.
    await request(server).get("/api/auth/github/callback?code=x&state=y").set("X-Forwarded-For", ip).expect(429);
    await request(server).get("/api/auth/github/login").set("X-Forwarded-For", freshIp()).expect(302);
  });

  it("counts signed-in users separately: user A running out does not block user B on the same IP", async () => {
    const a = await login("r-a");
    const b = await login("r-b");
    const ip = freshIp();
    for (let i = 0; i < 5; i++) await a.get("/api/auth/me").set("X-Forwarded-For", ip).expect(200);
    await a.get("/api/auth/me").set("X-Forwarded-For", ip).expect(429);
    await a.get("/api/auth/me").set("X-Forwarded-For", freshIp()).expect(429);
    await b.get("/api/auth/me").set("X-Forwarded-For", ip).expect(200);
    // Anonymous callers from that IP are keyed by IP, not by A.
    await request(app.getHttpServer()).get("/api/auth/me").set("X-Forwarded-For", ip).expect(401);
  });

  it("keys a forged session cookie by IP, so made-up cookies cannot mint fresh limits", async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer()).get("/api/tasks").set("X-Forwarded-For", ip).set("Cookie", `cp_session=forged-${i}`).expect(401);
    }
    await request(app.getHttpServer()).get("/api/tasks").set("X-Forwarded-For", ip).set("Cookie", "cp_session=forged-new").expect(429);
  });

  it("applies the stricter task-creation limit before the default one", async () => {
    const b = await login("r-b");
    const before = await b.get("/api/auth/me").expect(200);
    expect(before.headers["x-ratelimit-limit"]).toBe("5");
    // Invalid bodies still count: the limit runs before validation.
    for (let i = 0; i < 2; i++) expect((await b.post("/api/tasks").send({}).expect(400)).headers["x-ratelimit-limit"]).toBe("2");
    const limited = await b.post("/api/tasks").send({}).expect(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("never limits health checks", async () => {
    const ip = freshIp();
    for (let i = 0; i < 20; i++) {
      const res = await request(app.getHttpServer()).get("/api/health/live").set("X-Forwarded-For", ip).expect(200);
      expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
    }
    const ready = await request(app.getHttpServer()).get("/api/health").set("X-Forwarded-For", ip);
    expect(ready.status).not.toBe(429);
  });

  it("lets a normal webhook burst from one IP through (far above the default limit)", async () => {
    const ip = freshIp();
    // One listening server for the burst, in concurrent batches of ten deliveries.
    const server = app.getHttpServer().listen(0);
    const statuses: request.Response[] = [];
    try {
      for (let batch = 0; batch < 5; batch++) {
        statuses.push(
          ...(await Promise.all(
            Array.from({ length: 10 }, () =>
              request(server).post("/api/github/webhooks").set("X-Forwarded-For", ip).set("X-GitHub-Event", "ping").set("X-GitHub-Delivery", `${base}`).send({ zen: "hi" }),
            ),
          )),
        );
      }
    } finally {
      server.close();
    }
    expect(statuses).toHaveLength(50);
    // Unsigned, so refused by the signature check, but never by the limiter.
    expect(new Set(statuses.map((r) => r.status))).toEqual(new Set([401]));
    expect(statuses[0]!.headers["x-ratelimit-limit"]).toBe("600");
  });
});

/** Other suites sign in from loopback too; their counts would otherwise carry into this window. */
async function clearLoopbackAuthCounters(app: NestExpressApplication): Promise<void> {
  const redis = app.get<Redis>(REDIS);
  const keys = (await redis.keys("codepilot:ratelimit:auth:ip:*")).filter((k) => /127\.0\.0\.1|:ip:::1$/.test(k));
  if (keys.length > 0) await redis.del(...keys);
}

describe("rate limiting without trust proxy", () => {
  it("ignores X-Forwarded-For, so a client cannot pick a new IP to escape its limit", async () => {
    const app = await createApp({ limits: { TRUST_PROXY: "", RATE_LIMIT_AUTH: "2" } });
    try {
      // All requests come from loopback whatever they claim; clear what earlier runs left for it.
      await clearLoopbackAuthCounters(app);
      const server = app.getHttpServer();
      await request(server).get("/api/auth/github/login").set("X-Forwarded-For", freshIp()).expect(302);
      await request(server).get("/api/auth/github/login").set("X-Forwarded-For", freshIp()).expect(302);
      await request(server).get("/api/auth/github/login").set("X-Forwarded-For", freshIp()).expect(429);
    } finally {
      await clearLoopbackAuthCounters(app);
      await app.close();
    }
  });
});

describe("rate limiting while Redis is down", () => {
  it("fails open: requests are allowed rather than refused", async () => {
    // Nothing listens on port 1: every command fails or waits for a reconnect.
    const redis = new Redis("redis://127.0.0.1:1", { maxRetriesPerRequest: null, lazyConnect: true, retryStrategy: () => 50 });
    redis.on("error", () => undefined);
    const app = await createApp({ redis, limits: { RATE_LIMIT_AUTH: "1", RATE_LIMIT_DEFAULT: "1" } });
    try {
      const server = app.getHttpServer();
      for (let i = 0; i < 4; i++) {
        const res = await request(server).get("/api/auth/github/login").set("X-Forwarded-For", "10.255.255.1").expect(302);
        expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
      }
      await request(server).get("/api/auth/me").expect(401);
      await request(server).get("/api/auth/me").expect(401);
    } finally {
      // The shutdown hook must not wait for a Redis that never comes back.
      await app.close();
    }
    expect(redis.status).not.toBe("ready");
  });
});
