import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * Diffs, plans, check output, and summaries are model- or repository-written
 * text. The dashboard renders them as React text nodes only, which escape by
 * construction. This guard fails if any source file starts injecting raw HTML.
 */
const RAW_HTML = /dangerouslySetInnerHTML|\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write\(/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".spec.ts") ? [full] : [];
  });
}

describe("web sources", () => {
  it("never render raw HTML", () => {
    const files = sourceFiles(path.join(__dirname, ".."));
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.filter((f) => RAW_HTML.test(readFileSync(f, "utf8"))).map((f) => path.relative(path.join(__dirname, "../.."), f));
    expect(offenders).toEqual([]);
  });
});
