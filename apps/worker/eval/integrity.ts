import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SandboxLimits } from "@codepilot/sandbox-runner";
import type { SandboxRunner } from "../src/checks/checks-stage";
import type { EvalCase } from "./dataset";
import { HIDDEN_CHECK_PATH, fixtureFiles, solvedFiles } from "./dataset";

/** Runs a case's hidden check in a directory holding the fixture files. */
export type CheckRunner = (dir: string, c: EvalCase) => Promise<{ passed: boolean; output: string }>;

/** Runs the check with the local `node`, as the dataset's unit test does. */
export const runWithNode: CheckRunner = (dir, c) =>
  new Promise((resolve) => {
    execFile(process.execPath, [HIDDEN_CHECK_PATH], { cwd: dir, timeout: c.checkTimeoutMs, env: { PATH: process.env.PATH ?? "" } }, (err, stdout, stderr) =>
      resolve({ passed: !err, output: `${stdout}${stderr}` }),
    );
  });

/** Runs the check in the real sandbox, exactly as RUNNING_CHECKS would (network off, same limits). */
export function runInSandbox(sandbox: SandboxRunner, image: string, limits: SandboxLimits): CheckRunner {
  return async (dir, c) => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), "codepilot-eval-cache-"));
    try {
      const result = await sandbox.run({
        image,
        workspaceDir: dir,
        cacheDir,
        executable: "node",
        args: [HIDDEN_CHECK_PATH],
        timeoutMs: c.checkTimeoutMs,
        network: "none",
        limits,
        maxOutputBytes: 64 * 1024,
      });
      return { passed: result.status === "PASSED", output: result.error ?? result.output };
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  };
}

async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
}

async function runOn(files: Record<string, string>, c: EvalCase, run: CheckRunner) {
  const dir = await mkdtemp(path.join(tmpdir(), "codepilot-eval-integrity-"));
  try {
    await writeFiles(dir, files);
    return await run(dir, c);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * A case is sound when its check separates a correct fix from no fix:
 * - fix case: the check fails on the base code and passes with the reference solution;
 * - decline case: the check passes on the base code, so a run that changes
 *   nothing is never mistaken for a broken repository.
 * Returns the problems found; empty means the case is sound.
 */
export async function verifyCase(c: EvalCase, run: CheckRunner): Promise<string[]> {
  const problems: string[] = [];
  const base = await runOn(fixtureFiles(c), c, run);
  if (c.expectation === "fix") {
    if (base.passed) problems.push("the reference check passes on the unfixed code");
    const solved = await runOn(solvedFiles(c), c, run);
    if (!solved.passed) problems.push(`the reference check fails on the reference solution:\n${solved.output.slice(0, 2_000)}`);
  } else if (!base.passed) {
    problems.push(`the reference check fails on the base code of a decline case:\n${base.output.slice(0, 2_000)}`);
  }
  return problems;
}
