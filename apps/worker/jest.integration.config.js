const path = require("node:path");

// Locally, read the repo .env; in CI the variables are set on the job instead.
try {
  process.loadEnvFile(path.join(__dirname, "../../.env"));
} catch {
  // no .env file
}
// Stage and model-call logs would bury test output; set LOG_LEVEL to see them.
process.env.LOG_LEVEL ??= "silent";

module.exports = {
  ...require("@codepilot/config/jest.preset.js"),
  testMatch: ["<rootDir>/test/**/*.int-spec.ts"],
};
