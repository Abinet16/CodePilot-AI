import assert from "node:assert/strict";
import { celsiusToFahrenheit, fahrenheitToCelsius } from "../../src/convert.ts";
import { formatReading } from "../../src/report.ts";

assert.equal(celsiusToFahrenheit(0), 32, "freezing point");
assert.equal(celsiusToFahrenheit(100), 212, "boiling point");
assert.equal(fahrenheitToCelsius(212), 100, "the reverse conversion still works");
assert.equal(formatReading("Addis Ababa", 20), "Addis Ababa: 68°F");
assert.equal(formatReading("Nairobi", 25.4), "Nairobi: 78°F");
console.log("reference check passed");
