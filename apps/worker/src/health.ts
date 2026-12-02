import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Probe = () => Promise<unknown>;

export interface HealthReport {
  status: "ok" | "degraded" | "stopping";
  checks: Record<string, "ok" | "error">;
}

export interface HealthServerOptions {
  port: number;
  /** Loopback by default: Docker runs HEALTHCHECK inside the container, so nothing needs to reach it from outside. */
  host?: string;
  /** Each probe must resolve for the worker to be healthy, e.g. `SELECT 1` and Redis `PING`. */
  probes: Record<string, Probe>;
  /** A probe slower than this counts as failed, so a hung dependency cannot hang the health check. */
  timeoutMs?: number;
  /** True once shutdown has begun; the worker then reports 503 so orchestrators stop counting on it. */
  isStopping?: () => boolean;
}

export interface HealthServer {
  port: number;
  close(): Promise<void>;
}

/** Runs every probe concurrently with a timeout. Never throws. */
export async function checkHealth(probes: Record<string, Probe>, timeoutMs: number, stopping = false): Promise<HealthReport> {
  const entries = await Promise.all(
    Object.entries(probes).map(async ([name, probe]) => [name, (await withTimeout(probe, timeoutMs)) ? "ok" : "error"] as const),
  );
  const checks = Object.fromEntries(entries);
  if (stopping) return { status: "stopping", checks };
  return { status: entries.every(([, c]) => c === "ok") ? "ok" : "degraded", checks };
}

async function withTimeout(probe: Probe, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      probe().then(
        () => true,
        () => false,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A minimal HTTP health endpoint for the worker, which otherwise serves no
 * HTTP. GET /health answers 200 when every dependency responds, 503 when one
 * does not or the worker is shutting down. Responses carry only check names
 * and ok/error, never error messages or connection strings.
 */
export async function startHealthServer(options: HealthServerOptions): Promise<HealthServer> {
  const timeoutMs = options.timeoutMs ?? 3_000;
  const server: Server = createServer((req, res) => {
    if (req.method !== "GET" || (req.url !== "/health" && req.url !== "/health/live")) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
      return;
    }
    // Liveness: the event loop answers. Readiness (/health): dependencies answer too.
    const report =
      req.url === "/health/live"
        ? Promise.resolve<HealthReport>({ status: options.isStopping?.() ? "stopping" : "ok", checks: {} })
        : checkHealth(options.probes, timeoutMs, options.isStopping?.() ?? false);
    void report.then((body) => {
      res.writeHead(body.status === "ok" ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    });
  });
  // Health checks are tiny; do not let a slow client hold a socket open.
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host ?? "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
