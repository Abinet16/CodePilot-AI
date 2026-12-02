import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { PrismaService } from "../prisma/prisma.service";
import { REDIS } from "../redis/redis.provider";
import { HealthController, PROBE_TIMEOUT_MS } from "./health.controller";

describe("GET /health", () => {
  let app: INestApplication;
  const prisma = { $queryRaw: jest.fn() };
  const redis = { ping: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: REDIS, useValue: redis },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(() => app.close());

  it("returns 200 when all dependencies respond", async () => {
    prisma.$queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    redis.ping.mockResolvedValue("PONG");
    const res = await request(app.getHttpServer()).get("/health").expect(200);
    expect(res.body).toEqual({ status: "ok", checks: { database: "ok", redis: "ok" } });
  });

  it("returns 503 when a dependency is down", async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    redis.ping.mockRejectedValue(new Error("ECONNREFUSED"));
    const res = await request(app.getHttpServer()).get("/health").expect(503);
    expect(res.body.checks.redis).toBe("error");
  });

  it("returns 503 instead of hanging when a dependency never answers", async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    redis.ping.mockReturnValue(new Promise(() => undefined));
    const started = Date.now();
    const res = await request(app.getHttpServer()).get("/health").expect(503);
    expect(res.body).toEqual({ status: "degraded", checks: { database: "ok", redis: "error" } });
    expect(Date.now() - started).toBeLessThan(PROBE_TIMEOUT_MS + 1_000);
  }, 10_000);

  it("answers liveness without touching dependencies", async () => {
    prisma.$queryRaw.mockClear().mockRejectedValue(new Error("down"));
    redis.ping.mockClear().mockRejectedValue(new Error("down"));
    const res = await request(app.getHttpServer()).get("/health/live").expect(200);
    expect(res.body).toEqual({ status: "ok", checks: {} });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(redis.ping).not.toHaveBeenCalled();
  });
});
