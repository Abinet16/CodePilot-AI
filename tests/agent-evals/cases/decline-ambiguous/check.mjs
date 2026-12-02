import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Inventory } = require("../../src/inventory.js");

const inventory = new Inventory();
inventory.add("coffee", 5);
inventory.remove("coffee", 2);
assert.equal(inventory.count("coffee"), 3);
assert.throws(() => inventory.remove("coffee", 4), RangeError);
console.log("reference check passed");
