import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { serializeOpenApiDocument } from "./document";

/** Writes the OpenAPI document to the given path (default: docs/api/openapi.json, relative to apps/api). */
const target = resolve(process.argv[2] ?? "../../docs/api/openapi.json");
writeFileSync(target, serializeOpenApiDocument());
process.stdout.write(`Wrote ${target}\n`);
