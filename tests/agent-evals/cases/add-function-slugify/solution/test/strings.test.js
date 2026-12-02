const assert = require("node:assert/strict");
const { capitalize, slugify } = require("../src/strings");

assert.equal(capitalize("hello"), "Hello");
assert.equal(capitalize(""), "");

assert.equal(slugify("  Hello, World! "), "hello-world");
assert.equal(slugify("Node.js 22 Released"), "nodejs-22-released");
assert.equal(slugify("a  -  b"), "a-b");
console.log("strings tests passed");
