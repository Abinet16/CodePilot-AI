import { Writable } from "node:stream";
import { createLogger } from "@codepilot/observability";
import express from "express";
import request from "supertest";
import { NestLogger, requestContext } from "./logging";

function memoryLogger() {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split("\n").filter(Boolean)) lines.push(JSON.parse(line));
      done();
    },
  });
  return { log: createLogger({ service: "api", level: "debug", destination }), lines };
}

function app() {
  const { log, lines } = memoryLogger();
  const server = express();
  server.use(requestContext(log));
  server.get("/api/tasks/:id", (_req, res) => {
    log.info("loading task");
    res.json({ ok: true });
  });
  server.get("/api/auth/github/callback", (_req, res) => res.redirect("/"));
  server.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  server.get("/api/boom", (_req, res) => res.status(500).json({}));
  return { server, lines };
}

describe("requestContext", () => {
  it("echoes a well-formed request id and tags every log line of the request with it", async () => {
    const { server, lines } = app();
    const res = await request(server).get("/api/tasks/123").set("x-request-id", "req-abc-12345").expect(200);
    expect(res.headers["x-request-id"]).toBe("req-abc-12345");
    expect(lines.find((l) => l.msg === "loading task")).toMatchObject({ requestId: "req-abc-12345" });
    expect(lines.find((l) => l.msg === "request completed")).toMatchObject({
      requestId: "req-abc-12345",
      method: "GET",
      path: "/api/tasks/123",
      route: "/api/tasks/:id",
      status: 200,
      level: "info",
    });
  });

  it("replaces a missing or malformed request id with a fresh one", async () => {
    const { server } = app();
    const generated = await request(server).get("/api/tasks/1").expect(200);
    expect(generated.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    for (const bad of ['x" level="fatal', "a".repeat(200), "short"]) {
      const res = await request(server).get("/api/tasks/1").set("x-request-id", bad).expect(200);
      expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it("never logs the query string, where the OAuth callback carries its code", async () => {
    const { server, lines } = app();
    await request(server).get("/api/auth/github/callback?code=secret-oauth-code&state=abc").expect(302);
    expect(JSON.stringify(lines)).not.toContain("secret-oauth-code");
    expect(lines.at(-1)).toMatchObject({ path: "/api/auth/github/callback", status: 302 });
  });

  it("logs failures as errors and health probes only at debug", async () => {
    const { server, lines } = app();
    await request(server).get("/api/boom").expect(500);
    await request(server).get("/api/health").expect(200);
    expect(lines.find((l) => l.path === "/api/boom")).toMatchObject({ level: "error", status: 500 });
    expect(lines.find((l) => l.path === "/api/health")).toMatchObject({ level: "debug" });
  });
});

describe("NestLogger", () => {
  it("keeps Nest's context and error stacks as fields", () => {
    const { log, lines } = memoryLogger();
    const nest = new NestLogger(log);
    nest.log("Mapped {/api/tasks, GET} route", "RouterExplorer");
    nest.error("Unhandled exception", "Error: boom\n    at x", "ExceptionsHandler");
    expect(lines[0]).toMatchObject({ level: "info", context: "RouterExplorer", msg: "Mapped {/api/tasks, GET} route" });
    expect(lines[1]).toMatchObject({ level: "error", context: "ExceptionsHandler", stack: "Error: boom\n    at x" });
  });
});
