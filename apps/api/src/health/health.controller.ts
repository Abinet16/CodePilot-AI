import { Controller, Get, HttpStatus, Res } from "@nestjs/common";
import type { HealthResponse } from "@codepilot/contracts";
import { SkipThrottle } from "@nestjs/throttler";
import type { Response } from "express";
import Redis from "ioredis";
import { PrismaService } from "../prisma/prisma.service";
import { InjectRedis } from "../redis/redis.provider";

/**
 * A dependency slower than this counts as down. Without it the check hangs while
 * Redis is unreachable: the shared connection queues commands until it reconnects
 * (maxRetriesPerRequest: null, which BullMQ requires).
 */
export const PROBE_TIMEOUT_MS = 2_000;

/**
 * GET /health is readiness: the API can serve requests because PostgreSQL and
 * Redis answer. GET /health/live is liveness: the process answers, whatever
 * its dependencies do, so an orchestrator restarts it only when it is stuck.
 */
// Orchestrators probe health every few seconds; it is never rate-limited.
@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @InjectRedis() private readonly redis: Redis,
  ) {}

  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([
      this.probe(() => this.prisma.$queryRaw`SELECT 1`),
      this.probe(() => this.redis.ping()),
    ]);
    const checks = { database, redis };
    const healthy = Object.values(checks).every((c) => c === "ok");
    if (!healthy) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: healthy ? "ok" : "degraded", checks };
  }

  @Get("live")
  live(): HealthResponse {
    return { status: "ok", checks: {} };
  }

  private async probe(fn: () => Promise<unknown>): Promise<"ok" | "error"> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"error">((resolve) => {
      timer = setTimeout(() => resolve("error"), PROBE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([fn().then((): "ok" => "ok"), timeout]);
    } catch {
      return "error";
    } finally {
      clearTimeout(timer);
    }
  }
}
