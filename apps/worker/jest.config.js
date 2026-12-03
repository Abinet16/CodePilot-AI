const preset = require("@codepilot/config/jest.preset.js");

// The evaluation harness's scoring and dataset tests run with the unit tests.
module.exports = { ...preset, testMatch: [...preset.testMatch, "<rootDir>/eval/**/*.spec.ts"] };
