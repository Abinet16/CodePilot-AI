import assert from "node:assert/strict";
import { isEligible } from "../../src/eligibility.ts";

assert.equal(isEligible({ name: "Hana", age: 18, country: "ET" }), true, "exactly 18 in a supported country");
assert.equal(isEligible({ name: "Sami", age: 17, country: "ET" }), false, "17 is too young");
assert.equal(isEligible({ name: "Amina", age: 45, country: "KE" }), true, "an adult in a supported country");
assert.equal(isEligible({ name: "Lena", age: 18, country: "DE" }), false, "an unsupported country");
console.log("reference check passed");
