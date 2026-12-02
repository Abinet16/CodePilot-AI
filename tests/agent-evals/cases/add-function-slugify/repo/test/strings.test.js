const assert = require("node:assert/strict");
const { capitalize } = require("../src/strings");

assert.equal(capitalize("hello"), "Hello");
assert.equal(capitalize(""), "");
console.log("strings tests passed");
