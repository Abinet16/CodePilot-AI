import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildOpenApiDocument, openApiPath, serializeOpenApiDocument } from "./document";
import { API_ROUTES } from "./routes";

type Operation = {
  operationId: string;
  security: unknown[];
  responses: Record<string, { content?: { "application/json": { schema: { $ref: string } } } }>;
  "x-rate-limit-policy": string;
};
type Doc = { openapi: string; paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, unknown> } };

const COMMITTED = join(__dirname, "../../../../docs/api/openapi.json");

describe("OpenAPI document", () => {
  const doc = buildOpenApiDocument() as unknown as Doc;

  it("matches the committed docs/api/openapi.json (regenerate with `pnpm --filter @codepilot/api openapi`)", () => {
    expect(readFileSync(COMMITTED, "utf8")).toBe(serializeOpenApiDocument());
  });

  it("is deterministic", () => {
    expect(serializeOpenApiDocument()).toBe(serializeOpenApiDocument());
  });

  it("has one operation per registered route, with unique operation ids", () => {
    const operations = Object.entries(doc.paths).flatMap(([path, methods]) => Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`));
    expect(operations.sort()).toEqual(API_ROUTES.map((r) => `${r.method} ${openApiPath(r.path)}`).sort());
    const ids = API_ROUTES.map((r) => r.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("documents the ApiError envelope for every error response, and 429 wherever a route is rate limited", () => {
    for (const route of API_ROUTES) {
      const op = doc.paths[openApiPath(route.path)]![route.method.toLowerCase()]!;
      {
        expect(op.responses["500"]?.content?.["application/json"].schema.$ref).toBe("#/components/schemas/ApiError");
        for (const [status, response] of Object.entries(op.responses)) {
          // A route may document its own body for a status (health answers 503 with HealthResponse).
          if (Number(status) >= 400 && !route.responses[Number(status)]) expect({ op: op.operationId, status, ref: response.content?.["application/json"].schema.$ref }).toEqual({ op: op.operationId, status, ref: "#/components/schemas/ApiError" });
        }
        expect(op.responses["429"] !== undefined).toBe(op["x-rate-limit-policy"] !== "none");
      }
    }
  });

  it("marks session routes with the session cookie scheme and leaves public ones open", () => {
    for (const route of API_ROUTES) {
      const op = doc.paths[openApiPath(route.path)]![route.method.toLowerCase()]!;
      expect({ route: route.path, security: op.security }).toEqual({
        route: route.path,
        security: route.auth === "session" ? [{ session: [] }] : route.auth === "webhook-signature" ? [{ webhookSignature: [] }] : [],
      });
      if (route.auth === "session") expect(op.responses["401"]).toBeDefined();
    }
  });

  it("resolves every $ref to a component", () => {
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/([A-Za-z]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of new Set(refs)) expect(doc.components.schemas[ref]).toBeDefined();
  });
});
