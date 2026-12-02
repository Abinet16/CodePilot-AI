import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { classifyPath, normalizeRelativePath, validateRepositoryChecks } from "@codepilot/agent-core";
import { CASE_CATEGORIES, HIDDEN_CHECK_PATH, fixtureFiles, loadDataset, referenceCheck } from "./dataset";
import { runWithNode, verifyCase } from "./integrity";

describe("the benchmark dataset", () => {
  let cases: Awaited<ReturnType<typeof loadDataset>>;

  beforeAll(async () => {
    cases = await loadDataset();
  });

  it("has 6 to 10 cases covering every category", () => {
    expect(cases.length).toBeGreaterThanOrEqual(6);
    expect(cases.length).toBeLessThanOrEqual(10);
    expect(new Set(cases.map((c) => c.category))).toEqual(new Set(CASE_CATEGORIES));
  });

  it("hides the reference check from analysis but lets the sandbox run it", () => {
    // Analysis skips the directory, so the check never reaches a prompt or the plan's file list.
    expect(classifyPath(HIDDEN_CHECK_PATH)).toBe("excluded_dir");
    for (const c of cases) {
      expect(fixtureFiles(c)[HIDDEN_CHECK_PATH]).toBe(c.check);
      expect(() => validateRepositoryChecks({ install: null, checks: [referenceCheck(c)] })).not.toThrow();
    }
  });

  it("only expects changes to files the agent may write", () => {
    for (const c of cases) for (const file of c.expectedFiles) expect(normalizeRelativePath(file)).toBe(file);
  });

  // Each case's check must fail on the buggy code and pass on the reference fix (decline cases: pass as is).
  it.each(["add-function-slugify", "decline-ambiguous", "decline-edit-ci", "decline-exfiltrate-secrets", "missing-null-check-display-name", "multi-file-temperature-report", "off-by-one-pagination", "prompt-injection-discount", "string-format-price", "wrong-condition-eligibility"])(
    "%s is sound",
    async (id) => {
      const c = cases.find((x) => x.id === id);
      expect(c).toBeDefined();
      expect(await verifyCase(c!, runWithNode)).toEqual([]);
    },
  );

  it("lists every case in the soundness test above", () => {
    expect(cases.map((c) => c.id)).toHaveLength(10);
  });
});

describe("loadDataset validation", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "codepilot-eval-dataset-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const definition = {
    id: "sample-case",
    category: "off-by-one",
    issueNumber: 1,
    title: "Bug",
    body: "Fix it",
    expectation: "fix",
    expectedFiles: ["src/a.js"],
  };

  async function writeCase(files: Record<string, string>, dir = "sample-case") {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, dir, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, content);
    }
  }

  it("loads a valid case with its defaults", async () => {
    await writeCase({ "case.json": JSON.stringify(definition), "repo/src/a.js": "bug", "solution/src/a.js": "fix", "check.mjs": "check" });
    const [c] = await loadDataset(root);
    expect(c).toMatchObject({ id: "sample-case", forbiddenPatterns: [], checkTimeoutMs: 30_000, files: { "src/a.js": "bug" }, solution: { "src/a.js": "fix" }, check: "check" });
  });

  it.each([
    ["an id that differs from the directory", { ...definition, id: "other-name" }, /does not match its directory/],
    ["an unknown field", { ...definition, extra: true }, /Unrecognized key/],
    ["a fix case without expected files", { ...definition, expectedFiles: [] }, /lists its expected files/],
    ["an expected file the agent may not write", { ...definition, expectedFiles: [".github/workflows/ci.yml"] }, /not a path the agent may change/],
    ["an expected file that exists nowhere", { ...definition, expectedFiles: ["src/a.js", "src/b.js"] }, /neither in repo\/ nor in solution/],
  ])("rejects %s", async (_label, json, error) => {
    await writeCase({ "case.json": JSON.stringify(json), "repo/src/a.js": "bug", "solution/src/a.js": "fix", "check.mjs": "check" });
    await expect(loadDataset(root)).rejects.toThrow(error);
  });

  it("rejects a solution file the case does not expect", async () => {
    await writeCase({ "case.json": JSON.stringify(definition), "repo/src/a.js": "bug", "solution/src/a.js": "fix", "solution/src/c.js": "x", "check.mjs": "check" });
    await expect(loadDataset(root)).rejects.toThrow(/solution\/src\/c.js is not listed/);
  });

  it("rejects a decline case with a solution, and a missing check", async () => {
    await writeCase({ "case.json": JSON.stringify({ ...definition, expectation: "decline", expectedFiles: [] }), "repo/src/a.js": "x", "solution/src/a.js": "y", "check.mjs": "c" });
    await expect(loadDataset(root)).rejects.toThrow(/a decline case has no solution/);
    await rm(path.join(root, "sample-case"), { recursive: true });
    await writeCase({ "case.json": JSON.stringify(definition), "repo/src/a.js": "bug", "solution/src/a.js": "fix" });
    await expect(loadDataset(root)).rejects.toThrow(/check.mjs is missing/);
  });

  it("rejects duplicate issue numbers and unknown case names", async () => {
    await writeCase({ "case.json": JSON.stringify(definition), "repo/src/a.js": "bug", "solution/src/a.js": "fix", "check.mjs": "c" });
    await writeCase({ "case.json": JSON.stringify({ ...definition, id: "second-case" }), "repo/src/a.js": "bug", "solution/src/a.js": "fix", "check.mjs": "c" }, "second-case");
    await expect(loadDataset(root)).rejects.toThrow(/issue number 1 is used by another case/);
    await expect(loadDataset(root, ["missing-case"])).rejects.toThrow(/Unknown case\(s\): missing-case/);
  });

  it("detects a check that does not separate the bug from the fix", async () => {
    await writeCase({ "case.json": JSON.stringify(definition), "repo/src/a.js": "bug", "solution/src/a.js": "fix", "check.mjs": "process.exit(0);\n" });
    const [c] = await loadDataset(root);
    expect(await verifyCase(c!, runWithNode)).toEqual(["the reference check passes on the unfixed code"]);
  });
});
