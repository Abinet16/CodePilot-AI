import { assertSeedAllowed, parseSeedArgs } from "./seed";

describe("demo seed arguments", () => {
  it("defaults to loading data without a session", () => {
    expect(parseSeedArgs([])).toEqual({ session: false, remove: false, force: false });
  });

  it("accepts the documented flags", () => {
    expect(parseSeedArgs(["--session", "--force"])).toEqual({ session: true, remove: false, force: true });
    expect(parseSeedArgs(["--remove"])).toEqual({ session: false, remove: true, force: false });
    expect(parseSeedArgs(["--help"])).toEqual({ help: true });
    expect(parseSeedArgs(["--", "--session"])).toEqual({ session: true, remove: false, force: false });
  });

  it.each([["--sesion"], ["session"], ["--force=true"]])("rejects unknown argument %s", (arg) => {
    expect(() => parseSeedArgs([arg])).toThrow(/Unknown argument/);
  });

  it("rejects --session with --remove", () => {
    expect(() => parseSeedArgs(["--remove", "--session"])).toThrow(/cannot be combined/);
  });
});

describe("assertSeedAllowed", () => {
  const options = { session: false, remove: false, force: false };

  it.each([[undefined], ["development"], ["test"]])("allows NODE_ENV=%s", (NODE_ENV) => {
    expect(() => assertSeedAllowed({ NODE_ENV }, options)).not.toThrow();
  });

  it("refuses production unless forced", () => {
    expect(() => assertSeedAllowed({ NODE_ENV: "production" }, options)).toThrow(/NODE_ENV=production/);
    expect(() => assertSeedAllowed({ NODE_ENV: "production" }, { ...options, force: true })).not.toThrow();
  });
});
