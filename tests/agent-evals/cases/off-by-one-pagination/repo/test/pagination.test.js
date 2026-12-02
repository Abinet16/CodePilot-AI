const assert = require("node:assert/strict");
const { totalPages } = require("../src/pagination");

assert.equal(totalPages(10, 3), 4);
assert.equal(totalPages(9, 3), 3);
assert.equal(totalPages(0, 3), 0);
console.log("pagination tests passed");
