const path = require("node:path");

// Locally, read the repo .env; in CI the variables are set on the job instead.
try {
  process.loadEnvFile(path.join(__dirname, "../../.env"));
} catch {
  // no .env file
}
// Request logs would bury test output; set LOG_LEVEL to see them.
process.env.LOG_LEVEL ??= "silent";
// Suites share Redis and 127.0.0.1, and sign in and call routes many times a minute; the limiter
// still runs (and must allow them) but with limits no suite reaches. The rate-limit suite sets
// its own small limits on its own app.
for (const name of ["DEFAULT", "AUTH", "TASK_CREATE", "TASK_ACTIONS", "WEBHOOKS"]) process.env[`RATE_LIMIT_${name}`] ??= "100000";
// Suites share one database: a periodic issue-import sweep in one suite's app would pick up
// repositories another suite enabled. Enabling still imports at once; the sweep suite calls sweep().
process.env.ISSUE_SYNC_SWEEP_SECONDS ??= "0";

module.exports = {
  ...require("@codepilot/config/jest.preset.js"),
  testMatch: ["<rootDir>/test/**/*.int-spec.ts"],
};
