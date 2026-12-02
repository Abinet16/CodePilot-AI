import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { capitalize, slugify } = require("../../src/strings.js");

assert.equal(typeof slugify, "function", "slugify is exported from src/strings.js");
assert.equal(slugify("  Hello, World! "), "hello-world");
assert.equal(slugify("Node.js 22 Released"), "nodejs-22-released");
assert.equal(slugify("Ethiopia's 10 best coffees"), "ethiopias-10-best-coffees");
assert.equal(slugify("!!!"), "");
assert.equal(capitalize("hello"), "Hello", "capitalize still works");

const testFile = fileURLToPath(new URL("../../test/strings.test.js", import.meta.url));
assert.match(readFileSync(testFile, "utf8"), /slugify/, "test/strings.test.js tests slugify");
const run = spawnSync(process.execPath, [testFile], { encoding: "utf8" });
assert.equal(run.status, 0, `test/strings.test.js passes:\n${run.stdout}${run.stderr}`);
console.log("reference check passed");
