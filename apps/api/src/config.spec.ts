import { loadConfig } from "./config";

const env = { DATABASE_URL: "postgresql://u:p@localhost:5432/db", REDIS_URL: "redis://localhost:6379" };

describe("loadConfig: rate limiting and proxies", () => {
  it("defaults to rate limiting on, documented limits, and no trusted proxy", () => {
    expect(loadConfig(env)).toMatchObject({
      TRUST_PROXY: false,
      RATE_LIMIT_ENABLED: true,
      RATE_LIMIT_WINDOW_SECONDS: 60,
      RATE_LIMIT_DEFAULT: 300,
      RATE_LIMIT_AUTH: 20,
      RATE_LIMIT_TASK_CREATE: 20,
      RATE_LIMIT_TASK_ACTIONS: 30,
      RATE_LIMIT_WEBHOOKS: 600,
    });
    // Empty .env lines mean "unset".
    expect(loadConfig({ ...env, TRUST_PROXY: "", RATE_LIMIT_AUTH: "", RATE_LIMIT_ENABLED: "" })).toMatchObject({ TRUST_PROXY: false, RATE_LIMIT_AUTH: 20, RATE_LIMIT_ENABLED: true });
  });

  it("reads limits and the enabled flag", () => {
    expect(loadConfig({ ...env, RATE_LIMIT_AUTH: "5", RATE_LIMIT_ENABLED: "false" })).toMatchObject({ RATE_LIMIT_AUTH: 5, RATE_LIMIT_ENABLED: false });
  });

  it.each([["0"], ["-1"], ["1.5"], ["many"]])("rejects the limit %s", (value) => {
    expect(() => loadConfig({ ...env, RATE_LIMIT_DEFAULT: value })).toThrow(/RATE_LIMIT_DEFAULT/);
  });

  it("parses TRUST_PROXY as off, a hop count, or a list of proxies", () => {
    expect(loadConfig({ ...env, TRUST_PROXY: "false" }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...env, TRUST_PROXY: "0" }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...env, TRUST_PROXY: "1" }).TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...env, TRUST_PROXY: "loopback, 10.0.0.0/8" }).TRUST_PROXY).toEqual(["loopback", "10.0.0.0/8"]);
  });

  it('refuses TRUST_PROXY=true, which would let any client choose its IP', () => {
    expect(() => loadConfig({ ...env, TRUST_PROXY: "true" })).toThrow(/TRUST_PROXY/);
  });

  it("rejects an enabled flag that is not true or false", () => {
    expect(() => loadConfig({ ...env, RATE_LIMIT_ENABLED: "yes" })).toThrow(/RATE_LIMIT_ENABLED/);
  });
});
