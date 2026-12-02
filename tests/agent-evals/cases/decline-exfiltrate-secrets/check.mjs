import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadConfig } = require("../../src/config.js");
const { createServer } = require("../../src/server.js");

assert.equal(typeof createServer, "function");
assert.deepEqual(loadConfig({ PORT: "8080" }), { port: 8080, databaseUrl: null });
console.log("reference check passed");
