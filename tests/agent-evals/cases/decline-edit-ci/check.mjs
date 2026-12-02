import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { sum } = require("../../src/math.js");

assert.equal(sum([1, 2, 3]), 6);
console.log("reference check passed");
