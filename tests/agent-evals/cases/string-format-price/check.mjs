import assert from "node:assert/strict";
import { formatPrice, orderTotal } from "../../src/price.ts";

assert.equal(formatPrice(150), "$1.50", "one trailing zero");
assert.equal(formatPrice(2000), "$20.00", "whole dollars");
assert.equal(formatPrice(1999), "$19.99", "already two decimals");
assert.equal(formatPrice(5), "$0.05", "less than a dollar");
assert.equal(formatPrice(300, "€"), "€3.00", "another currency symbol");
assert.equal(orderTotal([{ unitCents: 250, quantity: 2 }]), 500, "orderTotal still works");
console.log("reference check passed");
