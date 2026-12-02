import type { HealthServer } from "./health";
import { checkHealth, startHealthServer } from "./health";

const ok = () => Promise.resolve("PONG");
const down = () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.5:5432 password=hunter2"));
const hang = () => new Promise(() => undefined);

describe("checkHealth", () => {
  it("is ok when every probe resolves", async () => {
    await expect(checkHealth({ database: ok, redis: ok }, 100)).resolves.toEqual({ status: "ok", checks: { database: "ok", redis: "ok" } });
  });

  it("is degraded when a probe rejects", async () => {
    await expect(checkHealth({ database: ok, redis: down }, 100)).resolves.toEqual({
      status: "degraded",
      checks: { database: "ok", redis: "error" },
    });
  });

  it("counts a hung probe as failed after the timeout", async () => {
    const report = await checkHealth({ database: hang, redis: ok }, 20);
    expect(report).toEqual({ status: "degraded", checks: { database: "error", redis: "ok" } });
  });

  it("reports stopping during shutdown even when dependencies answer", async () => {
    await expect(checkHealth({ redis: ok }, 100, true)).resolves.toEqual({ status: "stopping", checks: { redis: "ok" } });
  });
});

describe("startHealthServer", () => {
  let server: HealthServer | undefined;
  let stopping = false;
  const probes = { database: ok, redis: ok as () => Promise<unknown> };

  beforeEach(async () => {
    stopping = false;
    probes.redis = ok;
    server = await startHealthServer({ port: 0, probes, timeoutMs: 50, isStopping: () => stopping });
  });

  afterEach(async () => {
    await server?.close();
  });

  const get = (path: string) => fetch(`http://127.0.0.1:${server!.port}${path}`);

  it("answers 200 with the check results when healthy", async () => {
    const res = await get("/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({ status: "ok", checks: { database: "ok", redis: "ok" } });
  });

  it("answers 503 without leaking the error when a dependency is down", async () => {
    probes.redis = down;
    const res = await get("/health");
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ status: "degraded", checks: { database: "ok", redis: "error" } });
    expect(text).not.toMatch(/ECONNREFUSED|hunter2|10\.0\.0\.5/);
  });

  it("answers 503 once shutdown has begun", async () => {
    stopping = true;
    expect((await get("/health")).status).toBe(503);
    expect((await get("/health/live")).status).toBe(503);
  });

  it("serves liveness without probing dependencies", async () => {
    probes.redis = down;
    const res = await get("/health/live");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status: "ok", checks: {} });
  });

  it("answers 404 for anything else", async () => {
    expect((await get("/")).status).toBe(404);
    expect((await get("/health?x=1")).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${server!.port}/health`, { method: "POST" })).status).toBe(404);
  });

  it("listens on loopback by default", async () => {
    await server?.close();
    server = await startHealthServer({ port: 0, probes });
    expect((await get("/health")).status).toBe(200);
  });
});
