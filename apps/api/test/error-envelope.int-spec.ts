import type { ApiError } from "@codepilot/contracts";
import { isApiError } from "@codepilot/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Response } from "supertest";
import type TestAgent from "supertest/lib/agent";
import { AppModule } from "../src/app.module";
import { DashboardService } from "../src/dashboard/dashboard.service";
import { GITHUB_API } from "../src/github/github.client";
import { configureApp } from "../src/main";
import { FakeGitHub } from "./fake-github";

Object.assign(process.env, {
  NODE_ENV: "test",
  WEB_ORIGIN: "http://localhost:3000",
  GITHUB_APP_ID: "1",
  GITHUB_APP_SLUG: "codepilot-test",
  GITHUB_APP_PRIVATE_KEY_PATH: "/not/read/because/github/is/faked",
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  GITHUB_WEBHOOK_SECRET: "envelope-webhook-secret",
});

const base = Date.now() * 1000 + 700;
const LEAKY_FAILURE = 'relation "users" does not exist: SELECT "password" FROM users -- token=ghs_abcdefghijklmnopqrst';

/**
 * Every failure, wherever it is raised (middleware, body parser, guard, pipe,
 * service, or an unknown route), answers with the one ApiError envelope, and
 * its requestId matches the x-request-id header.
 */
describe("error envelope (PostgreSQL)", () => {
  let app: NestExpressApplication;
  const github = new FakeGitHub();
  let alice: TestAgent;

  /** Asserts the envelope and the request id, and returns the body. */
  function envelope(res: Response, status: number): ApiError {
    expect(res.status).toBe(status);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(isApiError(res.body)).toBe(true);
    const body = res.body as ApiError;
    expect(body.statusCode).toBe(status);
    expect(body.requestId).toBeDefined();
    expect(body.requestId).toBe(res.headers["x-request-id"]);
    return body;
  }

  beforeAll(async () => {
    github.accounts.set("e-alice", { user: { id: base + 1, login: `e-alice-${base}`, name: null, email: null, avatar_url: null }, installations: [] });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GITHUB_API)
      .useValue(github)
      // A dependency failing in a way no route handles, with details that must not reach the client.
      .overrideProvider(DashboardService)
      .useValue({ overview: () => Promise.reject(new Error(LEAKY_FAILURE)), usage: () => Promise.reject(new Error(LEAKY_FAILURE)) })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
    configureApp(app);
    await app.init();

    alice = request.agent(app.getHttpServer());
    const start = await alice.get("/api/auth/github/login").expect(302);
    const state = new URL(start.headers.location as string).searchParams.get("state");
    await alice.get(`/api/auth/github/callback?code=e-alice&state=${state}`).expect(302);
  });

  afterAll(async () => {
    await app.close();
  });

  it("validation errors keep their issues", async () => {
    const body = envelope(await alice.post("/api/tasks").send({ repositoryId: "not-a-uuid", description: "short" }), 400);
    expect(body).toMatchObject({ error: "Bad Request", message: "Invalid request body" });
    expect(body.issues?.map((i) => i.path).sort()).toEqual(["description", "repositoryId"]);
    const query = envelope(await alice.get("/api/tasks?limit=0"), 400);
    expect(query.message).toBe("Invalid request query");
    expect(query.issues?.[0]?.path).toBe("limit");
  });

  it("malformed JSON gets a fixed message that does not echo the body", async () => {
    const res = await request(app.getHttpServer()).post("/api/tasks").set("Content-Type", "application/json").send('{"password":"hunter2",');
    const body = envelope(res, 400);
    expect(body.message).toBe("Malformed JSON in request body");
    expect(JSON.stringify(body)).not.toContain("hunter2");
  });

  it("a missing resource and an unknown route are 404s", async () => {
    expect(envelope(await alice.get("/api/tasks/00000000-0000-4000-8000-000000000000"), 404).error).toBe("Not Found");
    expect(envelope(await request(app.getHttpServer()).get("/api/no-such-route"), 404).error).toBe("Not Found");
  });

  it("a missing session is a 401", async () => {
    expect(envelope(await request(app.getHttpServer()).get("/api/tasks"), 401)).toMatchObject({ error: "Unauthorized", message: "Unauthorized" });
  });

  it("a non-JSON body is a 415 from the JSON-only middleware", async () => {
    const res = await alice.post("/api/tasks").type("form").send("repositoryId=x");
    expect(envelope(res, 415)).toMatchObject({ error: "Unsupported Media Type", message: "Request bodies must be application/json" });
  });

  it("an unexpected failure is a generic 500 that leaks nothing", async () => {
    const res = await alice.get("/api/dashboard");
    expect(envelope(res, 500)).toEqual({ statusCode: 500, error: "Internal Server Error", message: "Internal server error", requestId: res.headers["x-request-id"] });
    expect(res.text).not.toMatch(/password|ghs_|SELECT|users|stack|\.ts/);
  });

  it("echoes a caller-supplied request id in the body", async () => {
    const res = await request(app.getHttpServer()).get("/api/tasks").set("x-request-id", "client-trace-0001");
    expect(envelope(res, 401).requestId).toBe("client-trace-0001");
  });
});
