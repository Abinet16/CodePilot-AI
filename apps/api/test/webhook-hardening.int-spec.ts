import { createHmac } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { GITHUB_API } from "../src/github/github.client";
import { configureApp } from "../src/main";
import { FakeGitHub } from "./fake-github";

const WEBHOOK_SECRET = "hardening-webhook-secret";
Object.assign(process.env, {
  NODE_ENV: "test",
  WEB_ORIGIN: "http://localhost:3000",
  GITHUB_APP_ID: "1",
  GITHUB_APP_SLUG: "codepilot-test",
  GITHUB_APP_PRIVATE_KEY_PATH: "/not/read/because/github/is/faked",
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
});

const base = Date.now() * 1000 + 300;
const ids = { installation: base + 10, repository: base + 20, user: base + 1 };

const sign = (body: string | Buffer, secret = WEBHOOK_SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/**
 * Hostile webhook traffic: forged and tampered signatures, replays, oversized
 * and malformed bodies. None of it may change state; the oracle is the
 * repository, access, issue, delivery, and audit rows the suite owns.
 */
describe("webhook hardening (PostgreSQL)", () => {
  let app: NestExpressApplication;
  const prisma = new PrismaClient();
  let repositoryId: string;
  let deliveries = 0;
  const delivery = (name: string) => `${base}-${name}-${++deliveries}`;

  function post(event: string, deliveryId: string, body: string | Buffer, signature: string | null, contentType = "application/json") {
    const req = request(app.getHttpServer())
      .post("/api/github/webhooks")
      .set("Content-Type", contentType)
      .set("X-GitHub-Event", event)
      .set("X-GitHub-Delivery", deliveryId);
    if (signature !== null) req.set("X-Hub-Signature-256", signature);
    return req.send(body);
  }

  const removal = JSON.stringify({ action: "removed", installation: { id: ids.installation }, repositories_removed: [{ id: ids.repository }] });

  /** Everything a successful removal would change. */
  async function state() {
    const repository = await prisma.repository.findUniqueOrThrow({ where: { id: repositoryId } });
    return {
      enabled: repository.enabled,
      removedAt: repository.removedAt,
      access: await prisma.repositoryAccess.count({ where: { repositoryId } }),
      audits: await prisma.auditLog.count({ where: { action: { startsWith: "github." }, metadata: { path: ["deliveryId"], string_starts_with: `${base}-` } } }),
    };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GITHUB_API)
      .useValue(new FakeGitHub())
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
    configureApp(app);
    await app.init();

    const installation = await prisma.githubInstallation.create({ data: { installationId: BigInt(ids.installation), accountLogin: "acme" } });
    const repository = await prisma.repository.create({
      data: { installationId: installation.id, githubRepoId: BigInt(ids.repository), owner: "acme", name: `hooks-${base}`, defaultBranch: "main", enabled: true },
    });
    repositoryId = repository.id;
    const user = await prisma.user.create({ data: { githubId: BigInt(ids.user), githubLogin: `hooks-${base}` } });
    await prisma.repositoryAccess.create({ data: { userId: user.id, repositoryId, permission: "ADMIN" } });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("rejects forged, tampered, and malformed signatures on a state-changing event, before anything is stored", async () => {
    const before = await state();
    const tampered = removal.replace(`"removed"`, `"removed" `);
    const forgeries: Array<[string, string | null]> = [
      ["missing", null],
      ["wrong secret", sign(removal, "guessed-secret")],
      ["signed a different body", sign(tampered)],
      ["sha1 header format", `sha1=${createHmac("sha1", WEBHOOK_SECRET).update(removal).digest("hex")}`],
      ["bare digest", sign(removal).slice("sha256=".length)],
      ["truncated", sign(removal).slice(0, 40)],
      ["empty body signature", sign("")],
      ["uppercase hex", sign(removal).toUpperCase()],
    ];
    for (const [name, signature] of forgeries) {
      const id = delivery(`forged-${name.replace(/\W/g, "-")}`);
      const res = await post("installation_repositories", id, removal, signature);
      expect({ name, status: res.status }).toEqual({ name, status: 401 });
      expect(await prisma.webhookDelivery.count({ where: { deliveryId: id } })).toBe(0);
    }
    expect(await state()).toEqual(before);
  });

  it("treats a replayed delivery as a duplicate and does not roll back newer state", async () => {
    const issue = (action: string, state: "open" | "closed") =>
      JSON.stringify({ action, issue: { number: 9, title: "Replay me", body: null, state }, repository: { id: ids.repository } });
    const closed = issue("closed", "closed");
    const closedId = delivery("issue-closed");

    expect((await post("issues", closedId, closed, sign(closed)).expect(200)).body.outcome).toBe("processed");
    const reopened = issue("reopened", "open");
    expect((await post("issues", delivery("issue-reopened"), reopened, sign(reopened)).expect(200)).body.outcome).toBe("processed");

    // An attacker who captured the signed "closed" delivery replays it byte for byte.
    expect((await post("issues", closedId, closed, sign(closed)).expect(200)).body.outcome).toBe("duplicate");
    const stored = await prisma.issue.findFirstOrThrow({ where: { repositoryId, githubIssueNumber: 9 } });
    expect(stored.state).toBe("OPEN");
    expect(await prisma.webhookDelivery.count({ where: { deliveryId: closedId } })).toBe(1);
  });

  it("refuses an oversized payload without storing it", async () => {
    const before = await state();
    const huge = JSON.stringify({ action: "removed", installation: { id: ids.installation }, repositories_removed: [{ id: ids.repository }], pad: "x".repeat(6 * 1024 * 1024) });
    const id = delivery("oversized");
    await post("installation_repositories", id, huge, sign(huge)).expect(413);
    expect(await prisma.webhookDelivery.count({ where: { deliveryId: id } })).toBe(0);
    expect(await state()).toEqual(before);
  });

  it("refuses malformed JSON even when it is correctly signed", async () => {
    const before = await state();
    for (const body of ['{"action":"removed",', "not json", '{"a":1}garbage', "[1, 2"]) {
      const id = delivery("malformed");
      const res = await post("installation_repositories", id, body, sign(body));
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expect(await prisma.webhookDelivery.count({ where: { deliveryId: id } })).toBe(0);
    }
    // A non-JSON body is refused before parsing, even with a valid signature.
    const id = delivery("form");
    await post("installation_repositories", id, removal, sign(removal), "text/plain").expect(415);
    expect(await prisma.webhookDelivery.count({ where: { deliveryId: id } })).toBe(0);
    expect(await state()).toEqual(before);
  });

  it("ignores correctly signed payloads of the wrong shape without changing state", async () => {
    const before = await state();
    const shapes: Array<[string, object]> = [
      ["installation_repositories", { action: "removed", installation: { id: ids.installation }, repositories_removed: "all" }],
      ["installation_repositories", { action: "removed", installation: { id: String(ids.installation) }, repositories_removed: [{ id: ids.repository }] }],
      ["installation_repositories", { action: "removed", installation: { id: ids.installation }, repositories_removed: [{ id: -1 }, { id: 1.5 }] }],
      ["installation", { action: "deleted", installation: { id: { $gt: 0 } } }],
      ["issues", { action: "opened", issue: { number: "1; DROP TABLE issues", title: "x", body: null, state: "open" }, repository: { id: ids.repository } }],
      ["pull_request", { action: "closed", pull_request: { number: 1, state: "closed", merged_at: null, closed_at: null, updated_at: "now", head: { sha: "../../etc" } }, repository: { id: ids.repository } }],
      ["repository", { action: "renamed", repository: { id: ids.repository, name: 7, owner: null } }],
    ];
    for (const [event, payload] of shapes) {
      const body = JSON.stringify(payload);
      const res = await post(event, delivery(`shape-${event}`), body, sign(body)).expect(200);
      expect({ event, outcome: res.body.outcome }).toEqual({ event, outcome: "ignored" });
    }
    expect(await state()).toEqual(before);
    expect(await prisma.repository.findUniqueOrThrow({ where: { id: repositoryId } })).toMatchObject({ name: `hooks-${base}`, owner: "acme" });
  });

  it("requires the delivery headers on a signed request", async () => {
    const body = JSON.stringify({ zen: "hi" });
    await request(app.getHttpServer()).post("/api/github/webhooks").set("Content-Type", "application/json").set("X-Hub-Signature-256", sign(body)).send(body).expect(400);
    await post("ping", "x".repeat(101), body, sign(body)).expect(400);
  });

  it("does not let a payload pollute object prototypes", async () => {
    const body = '{"action":"opened","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"issue":{"number":10,"title":"t","body":null,"state":"open","__proto__":{"pull_request":null}},"repository":{"id":' + ids.repository + "}}";
    await post("issues", delivery("proto"), body, sign(body)).expect(200);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("never grants access: a signed delivery that adds repositories or installs the app creates no access rows", async () => {
    const otherRepo = await prisma.repository.create({
      data: {
        installationId: (await prisma.githubInstallation.findUniqueOrThrow({ where: { installationId: BigInt(ids.installation) } })).id,
        githubRepoId: BigInt(base + 30),
        owner: "acme",
        name: `hooks-added-${base}`,
        defaultBranch: "main",
        removedAt: new Date(),
      },
    });
    const added = JSON.stringify({ action: "added", installation: { id: ids.installation }, repositories_added: [{ id: base + 30 }], repositories_removed: [] });
    await post("installation_repositories", delivery("added"), added, sign(added)).expect(200);
    const created = JSON.stringify({ action: "created", installation: { id: base + 40, account: { login: "mallory" } }, repositories: [{ id: base + 30 }], sender: { id: ids.user } });
    await post("installation", delivery("created"), created, sign(created)).expect(200);

    expect(await prisma.repositoryAccess.count({ where: { repositoryId: otherRepo.id } })).toBe(0);
    // Re-added repositories become visible again but stay disabled until someone with access enables them.
    expect(await prisma.repository.findUniqueOrThrow({ where: { id: otherRepo.id } })).toMatchObject({ removedAt: null, enabled: false });
    expect(await prisma.repositoryAccess.count({ where: { user: { githubId: BigInt(ids.user) } } })).toBe(1);
  });
});
