import type { TaskJobKey } from "@codepilot/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type TestAgent from "supertest/lib/agent";
import { AppModule } from "../src/app.module";
import { GITHUB_API } from "../src/github/github.client";
import { configureApp } from "../src/main";
import { TaskQueue } from "../src/tasks/task-queue";
import type { FakeGitHub } from "./fake-github";

/** Environment for an app whose GitHub is faked. Call before the app is created. */
export function useTestEnvironment(webhookSecret: string): void {
  Object.assign(process.env, {
    NODE_ENV: "test",
    WEB_ORIGIN: "http://localhost:3000",
    GITHUB_APP_ID: "1",
    GITHUB_APP_SLUG: "codepilot-test",
    GITHUB_APP_PRIVATE_KEY_PATH: "/not/read/because/github/is/faked",
    GITHUB_CLIENT_ID: "client-id",
    GITHUB_CLIENT_SECRET: "client-secret",
    GITHUB_WEBHOOK_SECRET: webhookSecret,
  });
}

export class NoopTaskQueue {
  async enqueue(_taskId: string, _key?: TaskJobKey): Promise<void> {}
  async remove(_taskId: string, _keys: TaskJobKey[]): Promise<void> {}
}

/** The full API with GitHub and the task queue replaced by fakes. */
export async function createTestApp(github: FakeGitHub): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GITHUB_API)
    .useValue(github)
    .overrideProvider(TaskQueue)
    .useValue(new NoopTaskQueue())
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
  configureApp(app);
  await app.init();
  return app;
}

/** Signs in through the real OAuth flow with a code the fake GitHub knows. */
export async function login(app: NestExpressApplication, code: string): Promise<TestAgent> {
  const agent = request.agent(app.getHttpServer());
  const start = await agent.get("/api/auth/github/login").expect(302);
  const state = new URL(start.headers.location as string).searchParams.get("state");
  await agent.get(`/api/auth/github/callback?code=${code}&state=${state}`).expect(302);
  return agent;
}

/** Polls until `check` returns a value (not undefined) or the timeout passes. */
export async function eventually<T>(check: () => Promise<T | undefined>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
