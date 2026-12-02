import Collapse from "antd/es/collapse";
import Tag from "antd/es/tag";
import { parseUnifiedDiff } from "@/lib/diff";

/** Lines rendered across all files before the rest is cut off, to keep huge diffs from freezing the page. */
const MAX_LINES = 4_000;
/** Files larger than this start collapsed. */
const COLLAPSE_AFTER = 400;

const CHANGE_LABELS = { create: "added", modify: "modified", delete: "deleted" } as const;

/**
 * A unified diff, one collapsible table per file. Model-written code is rendered as text only, never as HTML.
 * Collapsed files stay in the DOM (forceRender), like the <details> they replace.
 */
export function DiffView({ diff }: { diff: string }) {
  const files = parseUnifiedDiff(diff);
  if (files.length === 0) return <p className="text-sm text-muted">The diff is empty.</p>;

  let budget = MAX_LINES;
  let hidden = 0;
  const open: string[] = [];
  const items = files.map((file) => {
    const lineCount = file.hunks.reduce((n, h) => n + h.lines.length + 1, 0);
    const shown = budget > 0;
    if (!shown) hidden += lineCount;
    budget -= lineCount;
    if (shown && lineCount <= COLLAPSE_AFTER) open.push(file.path);
    return {
      key: file.path,
      forceRender: true,
      className: "diff-file-box",
      label: (
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <code className="break-all">{file.path}</code>
          <Tag className="me-0">{CHANGE_LABELS[file.change]}</Tag>
          <span className="text-ok">+{file.additions}</span>
          <span className="text-bad">−{file.deletions}</span>
        </span>
      ),
      children: !shown ? (
        <p className="m-0 p-3 text-sm text-muted">Not shown: the diff is too large to display in full.</p>
      ) : file.binary ? (
        <p className="m-0 p-3 text-sm text-muted">Binary file.</p>
      ) : (
        <div className="max-h-[560px] overflow-x-auto" tabIndex={0} aria-label={`Diff of ${file.path}`} role="region">
          <table className="diff-table w-full border-collapse font-mono text-xs leading-normal">
            <tbody>
              {file.hunks.map((hunk, h) => [
                <tr key={`h${h}`} className="hunk bg-subtle text-muted">
                  <td className="ln w-[1%] min-w-10 border-r border-line" />
                  <td className="ln w-[1%] min-w-10 border-r border-line" />
                  <td className="code py-1">{hunk.header}</td>
                </tr>,
                ...hunk.lines.map((line, i) => (
                  <tr key={`${h}-${i}`} className={line.kind}>
                    <td className="ln w-[1%] min-w-10 border-r border-line text-right text-muted select-none">{line.oldLine ?? ""}</td>
                    <td className="ln w-[1%] min-w-10 border-r border-line text-right text-muted select-none">{line.newLine ?? ""}</td>
                    <td className={line.kind === "note" ? "code text-muted italic" : "code"}>
                      {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                      {line.text}
                    </td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      ),
    };
  });

  return (
    <div className="mt-3 grid grid-cols-1 gap-3">
      <Collapse size="small" defaultActiveKey={open} items={items} styles={{ body: { padding: 0 } }} />
      {hidden > 0 && <p className="m-0 text-sm text-muted">{hidden.toLocaleString()} more lines are not shown.</p>}
    </div>
  );
}
