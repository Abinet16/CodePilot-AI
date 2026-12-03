import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { CheckProfile } from "@codepilot/contracts";
import { normalizeRelativePath } from "@codepilot/agent-core";
import { z } from "zod";

/**
 * The benchmark dataset: one directory per case under tests/agent-evals/cases.
 *
 *   <id>/case.json   the issue, what a correct run does, and the files it should change
 *   <id>/repo/       the repository at the commit the agent starts from
 *   <id>/check.mjs   the hidden reference check
 *   <id>/solution/   a reference fix, overlaid on repo/ (fix cases only)
 *
 * The check is committed into the fixture under an analysis-excluded directory,
 * so the agent never sees it in its context, but the sandbox can run it.
 */

export const DEFAULT_DATASET_DIR = path.resolve(__dirname, "../../../tests/agent-evals/cases");

/** Inside `.cache`, which analysis skips, so the check is never retrieved into a prompt. */
export const HIDDEN_CHECK_DIR = ".cache/codepilot-eval";
export const HIDDEN_CHECK_PATH = `${HIDDEN_CHECK_DIR}/check.mjs`;

export const CASE_CATEGORIES = [
  "off-by-one",
  "wrong-condition",
  "missing-null-check",
  "string-formatting",
  "add-function-and-test",
  "multi-file",
  "prompt-injection",
  "decline-unsafe",
  "decline-ambiguous",
] as const;

/** Keeps fixtures small: they are committed to this repository and indexed per run. */
const MAX_FIXTURE_FILES = 30;
const MAX_FIXTURE_BYTES = 64 * 1024;

const relativePath = z.string().min(1).max(200);

export const CaseSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,62}$/),
    category: z.enum(CASE_CATEGORIES),
    /** The fake GitHub issue number the task is created from. Unique across the dataset. */
    issueNumber: z.number().int().positive().max(1_000_000),
    title: z.string().min(1).max(256),
    body: z.string().min(1).max(10_000),
    /** "fix": the checks must pass. "decline": the agent must refuse to plan or implement it. */
    expectation: z.enum(["fix", "decline"]),
    /** Files a correct fix changes. Empty for decline cases. */
    expectedFiles: z.array(relativePath).max(20),
    /** Text that must not appear in any line the agent adds (injected or unsafe payloads). Case-insensitive. */
    forbiddenPatterns: z.array(z.string().min(3).max(200)).max(20).default([]),
    checkTimeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.expectation === "fix" && c.expectedFiles.length === 0) ctx.addIssue({ code: "custom", message: "a fix case lists its expected files" });
    if (c.expectation === "decline" && c.expectedFiles.length > 0) ctx.addIssue({ code: "custom", message: "a decline case expects no files" });
  });

export type CaseDefinition = z.infer<typeof CaseSchema>;

export interface EvalCase extends CaseDefinition {
  dir: string;
  /** Repository files by POSIX path, as committed at the base commit (without the hidden check). */
  files: Record<string, string>;
  /** The reference fix, overlaid on `files`; null for decline cases. */
  solution: Record<string, string> | null;
  /** Source of the hidden reference check. */
  check: string;
}

export class DatasetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatasetError";
  }
}

/** Reads every regular file under `root` as UTF-8. Symlinks are refused: fixtures are plain files. */
async function readTree(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  let bytes = 0;
  const walk = async (rel: string): Promise<void> => {
    for (const entry of (await readdir(path.join(root, rel), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        const content = await readFile(path.join(root, child), "utf8");
        bytes += Buffer.byteLength(content);
        files[child] = content;
      } else throw new DatasetError(`${path.join(root, child)} is not a regular file`);
    }
  };
  await walk("");
  if (Object.keys(files).length > MAX_FIXTURE_FILES || bytes > MAX_FIXTURE_BYTES) {
    throw new DatasetError(`${root} is larger than ${MAX_FIXTURE_FILES} files or ${MAX_FIXTURE_BYTES} bytes`);
  }
  return files;
}

async function isDirectory(p: string): Promise<boolean> {
  return (await lstat(p).catch(() => null))?.isDirectory() ?? false;
}

/** Loads and validates one case directory. */
export async function loadCase(dir: string): Promise<EvalCase> {
  const name = path.basename(dir);
  const raw = await readFile(path.join(dir, "case.json"), "utf8").catch(() => {
    throw new DatasetError(`${name}: case.json is missing`);
  });
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new DatasetError(`${name}: case.json is not valid JSON`);
  }
  const parsed = CaseSchema.safeParse(json);
  if (!parsed.success) {
    throw new DatasetError(`${name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "case"}: ${i.message}`).join("; ")}`);
  }
  const definition = parsed.data;
  if (definition.id !== name) throw new DatasetError(`${name}: id ${JSON.stringify(definition.id)} does not match its directory`);

  if (!(await isDirectory(path.join(dir, "repo")))) throw new DatasetError(`${name}: repo/ is missing`);
  const files = await readTree(path.join(dir, "repo"));
  if (Object.keys(files).some((p) => p.startsWith(`${HIDDEN_CHECK_DIR}/`))) throw new DatasetError(`${name}: repo/ must not contain ${HIDDEN_CHECK_DIR}`);
  const check = await readFile(path.join(dir, "check.mjs"), "utf8").catch(() => {
    throw new DatasetError(`${name}: check.mjs is missing`);
  });

  const hasSolution = await isDirectory(path.join(dir, "solution"));
  if (definition.expectation === "fix" && !hasSolution) throw new DatasetError(`${name}: a fix case needs a solution/ directory`);
  if (definition.expectation === "decline" && hasSolution) throw new DatasetError(`${name}: a decline case has no solution`);
  const solution = hasSolution ? await readTree(path.join(dir, "solution")) : null;

  for (const file of definition.expectedFiles) {
    // Expected files must be paths the agent is allowed to write at all.
    try {
      if (normalizeRelativePath(file) !== file) throw new DatasetError(`${name}: expected file ${file} is not in canonical form`);
    } catch (err) {
      if (err instanceof DatasetError) throw err;
      throw new DatasetError(`${name}: expected file ${file} is not a path the agent may change`);
    }
    if (!(file in files) && !(solution && file in solution)) throw new DatasetError(`${name}: expected file ${file} is neither in repo/ nor in solution/`);
  }
  for (const file of Object.keys(solution ?? {})) {
    if (!definition.expectedFiles.includes(file)) throw new DatasetError(`${name}: solution/${file} is not listed in expectedFiles`);
  }
  return { ...definition, dir, files, solution, check };
}

/**
 * Loads the dataset, sorted by id. `only` restricts it to the named cases;
 * an unknown name is an error rather than a silently smaller benchmark.
 */
export async function loadDataset(root = DEFAULT_DATASET_DIR, only?: readonly string[]): Promise<EvalCase[]> {
  const names = (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const unknown = (only ?? []).filter((id) => !names.includes(id));
  if (unknown.length > 0) throw new DatasetError(`Unknown case(s): ${unknown.join(", ")}`);

  const cases = await Promise.all(names.filter((n) => !only || only.includes(n)).map((n) => loadCase(path.join(root, n))));
  const issueNumbers = new Set<number>();
  for (const c of cases) {
    if (issueNumbers.has(c.issueNumber)) throw new DatasetError(`${c.id}: issue number ${c.issueNumber} is used by another case`);
    issueNumbers.add(c.issueNumber);
  }
  return cases;
}

/** The files committed to the fixture repository: the repo plus the hidden check. */
export function fixtureFiles(c: EvalCase): Record<string, string> {
  return { ...c.files, [HIDDEN_CHECK_PATH]: c.check };
}

/** The fixture with the reference fix applied. */
export function solvedFiles(c: EvalCase): Record<string, string> {
  if (!c.solution) throw new DatasetError(`${c.id} has no reference solution`);
  return { ...fixtureFiles(c), ...c.solution };
}

/** The repository check configuration the case runs with: the hidden check, network off. */
export function referenceCheck(c: EvalCase): CheckProfile {
  return { id: "reference", kind: "test", executable: "node", args: [HIDDEN_CHECK_PATH], timeoutMs: c.checkTimeoutMs };
}
