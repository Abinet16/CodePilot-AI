import { STATUS_CODES } from "node:http";
import { ApiErrorSchema } from "@codepilot/contracts";
import { z } from "zod";
import { API_ROUTES, ApiRoute, NAMED_SCHEMAS, SHARED_SCHEMAS } from "./routes";

type Json = Record<string, unknown>;
type JsonSchema = Json & { properties?: Record<string, Json>; required?: string[] };

const REF = (name: string) => `#/components/schemas/${name}`;

/** Bumped by hand when the API changes incompatibly. */
export const API_VERSION = "1.0.0";

/** What each error status means on this API (docs/api/endpoints.md#status-codes). */
const ERROR_DESCRIPTIONS: Record<number, string> = {
  400: "Invalid parameters, query, or body (validation problems in `issues`), or an invalid cursor",
  401: "No session, or an expired or revoked one (webhooks: a bad signature)",
  403: "Signed in, but below the GitHub permission the action needs",
  404: "Not found, or not visible to this user",
  409: "Conflicts with the current state",
  429: "Rate limit exceeded; see the Retry-After header",
  500: "Unexpected server error (details only in the server log, under the request id)",
  502: "A GitHub API call failed",
  503: "Not configured on this server, or a dependency (queue, database) is unavailable",
};

/** Turns `/api/tasks/:id` into `/api/tasks/{id}`. */
export function openApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function schemaName(schema: z.ZodType): string {
  const entry = Object.entries(NAMED_SCHEMAS).find(([, s]) => s === schema);
  if (!entry) throw new Error("Every route body and response schema needs a name in NAMED_SCHEMAS");
  return entry[0];
}

function strip(schema: Json): Json {
  const rest = { ...schema };
  delete rest["$schema"];
  delete rest["$id"];
  return dropSafeIntegerBounds(rest) as Json;
}

/** z.number().int() states JavaScript's safe-integer range as bounds; they add noise, not information. */
function dropSafeIntegerBounds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropSafeIntegerBounds);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value).filter(
    ([key, v]) => !((key === "minimum" && v === Number.MIN_SAFE_INTEGER) || (key === "maximum" && v === Number.MAX_SAFE_INTEGER)),
  );
  return Object.fromEntries(entries.map(([key, v]) => [key, dropSafeIntegerBounds(v)]));
}

/** JSON Schemas of the named components, as responses (output) or request bodies (input). */
function components(): Record<string, Json> {
  const responses = new Set<string>();
  const bodies = new Set<string>();
  for (const route of API_ROUTES) {
    if (route.body) bodies.add(schemaName(route.body));
    for (const spec of Object.values(route.responses)) if (spec.schema) responses.add(schemaName(spec.schema));
  }
  const generate = (named: Record<string, z.ZodType>, io: "input" | "output") => {
    const registry = z.registry<{ id: string }>();
    for (const name of Object.keys(named).sort()) registry.add(named[name]!, { id: name });
    const { schemas } = z.toJSONSchema(registry, { io, uri: REF, unrepresentable: "throw" }) as { schemas: Record<string, Json> };
    return Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, strip(schema)]));
  };
  const pick = (names: Set<string>) => Object.fromEntries([...names].map((name) => [name, NAMED_SCHEMAS[name]!]));
  const output = generate({ ...pick(responses), ...SHARED_SCHEMAS, ApiError: ApiErrorSchema }, "output");
  const input = generate(pick(bodies), "input");
  for (const name of Object.keys(input)) {
    if (output[name] && JSON.stringify(output[name]) !== JSON.stringify(input[name])) {
      throw new Error(`Schema ${name} differs as a request body and as a response; give the two uses different names`);
    }
  }
  const all: Record<string, Json> = { ...output, ...input };
  return Object.fromEntries(Object.keys(all).sort().map((name) => [name, all[name]!]));
}

function parameters(route: ApiRoute): Json[] {
  const list: Json[] = [];
  for (const [location, schema] of [
    ["path", route.params],
    ["query", route.query],
  ] as const) {
    if (!schema) continue;
    const json = strip(z.toJSONSchema(schema, { io: "input", unrepresentable: "throw" }) as Json) as JsonSchema;
    for (const [name, property] of Object.entries(json.properties ?? {})) {
      list.push({ name, in: location, required: location === "path" || (json.required ?? []).includes(name), schema: property });
    }
  }
  return list;
}

function errorStatuses(route: ApiRoute): number[] {
  const statuses = new Set(route.errors ?? []);
  if (route.params || route.query || route.body) statuses.add(400);
  if (route.auth === "session" || route.auth === "webhook-signature") statuses.add(401);
  if (route.auth === "oauth-state") statuses.add(400);
  if (route.body) statuses.add(415);
  if (route.rateLimit !== "none") statuses.add(429);
  statuses.add(500);
  return [...statuses].sort((a, b) => a - b);
}

function operation(route: ApiRoute): Json {
  const responses: Record<string, Json> = {};
  for (const [status, spec] of Object.entries(route.responses)) {
    responses[status] = spec.redirect
      ? { description: spec.description, headers: { Location: { schema: { type: "string" } } } }
      : spec.schema
        ? { description: spec.description, content: { "application/json": { schema: { $ref: REF(schemaName(spec.schema)) } } } }
        : { description: spec.description };
  }
  for (const status of errorStatuses(route)) {
    responses[String(status)] ??= {
      description: ERROR_DESCRIPTIONS[status] ?? STATUS_CODES[status] ?? "Error",
      content: { "application/json": { schema: { $ref: REF("ApiError") } } },
    };
  }
  const security = route.auth === "session" ? [{ session: [] }] : route.auth === "webhook-signature" ? [{ webhookSignature: [] }] : [];
  const params = parameters(route);
  return {
    operationId: route.operationId,
    tags: [route.tag],
    summary: route.summary,
    ...(route.description ? { description: route.description } : {}),
    security,
    ...(params.length ? { parameters: params } : {}),
    ...(route.body ? { requestBody: { required: true, content: { "application/json": { schema: { $ref: REF(schemaName(route.body)) } } } } } : {}),
    responses,
    "x-rate-limit-policy": route.rateLimit,
    ...(route.permission ? { "x-min-repository-permission": route.permission } : {}),
  };
}

/**
 * The OpenAPI 3.1 document, generated from the route registry and the Zod
 * schemas in @codepilot/contracts. Deterministic: the same code always gives
 * the same document, so the committed copy (docs/api/openapi.json) can be
 * checked for drift.
 */
export function buildOpenApiDocument(): Json {
  const paths: Record<string, Record<string, Json>> = {};
  for (const route of [...API_ROUTES].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))) {
    const path = openApiPath(route.path);
    paths[path] ??= {};
    paths[path][route.method.toLowerCase()] = operation(route);
  }
  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    info: {
      title: "CodePilot AI API",
      version: API_VERSION,
      description:
        "Generated from the Zod schemas in @codepilot/contracts and the route registry in apps/api/src/openapi/routes.ts. " +
        "Every error response uses the ApiError envelope. Rate-limit policies are in x-rate-limit-policy; see docs/api/endpoints.md.",
    },
    servers: [{ url: "/" }],
    tags: [...new Set(API_ROUTES.map((r) => r.tag))].sort().map((name) => ({ name })),
    paths,
    components: {
      schemas: components(),
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "cp_session", description: "Opaque session cookie set by GitHub sign-in." },
        webhookSignature: {
          type: "apiKey",
          in: "header",
          name: "X-Hub-Signature-256",
          description: "HMAC-SHA256 of the raw body with the GitHub App's webhook secret.",
        },
      },
    },
  };
}

/** The document as committed: two-space JSON with a trailing newline. */
export function serializeOpenApiDocument(): string {
  return `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;
}
