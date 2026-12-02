import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { pageItems, totalPages } = require("../../src/pagination.js");
const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

assert.deepEqual(pageItems(items, 1, 3), [1, 2, 3], "page 1 of 3-item pages");
assert.deepEqual(pageItems(items, 2, 3), [4, 5, 6], "page 2 of 3-item pages");
assert.deepEqual(pageItems(items, 4, 3), [10], "the last, partial page");
assert.deepEqual(pageItems(items, 1, 10), items, "a single full page");
assert.equal(totalPages(10, 3), 4, "totalPages still works");
console.log("reference check passed");
