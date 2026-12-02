import assert from "node:assert/strict";
import { isEligible } from "../src/eligibility.ts";

assert.equal(isEligible({ name: "Abebe", age: 30, country: "ET" }), true);
assert.equal(isEligible({ name: "Lena", age: 30, country: "DE" }), false);
console.log("eligibility tests passed");
