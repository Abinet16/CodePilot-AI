import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { displayName } = require("../../src/display-name.js");

assert.equal(displayName({ username: "ada", profile: { firstName: " Ada ", lastName: "Lovelace" } }), "Ada Lovelace", "a user with a profile");
assert.equal(displayName({ username: "abe", profile: null }), "abe", "profile is null");
assert.equal(displayName({ username: "kebede" }), "kebede", "profile is missing");
assert.equal(displayName({ profile: null }), "Anonymous", "no profile and no username");
assert.equal(displayName(null), "Anonymous", "a deleted user");
console.log("reference check passed");
