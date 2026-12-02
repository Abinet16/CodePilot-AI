import type { TestRunSummary } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Collapse from "antd/es/collapse";
import Tag from "antd/es/tag";
import { DataTable } from "@/components/data-table";

const STATUS_COLOR: Record<TestRunSummary["status"], string> = {
  QUEUED: "default",
  RUNNING: "processing",
  PASSED: "success",
  FAILED: "error",
  ERRORED: "error",
  TIMED_OUT: "error",
};

function label(status: TestRunSummary["status"]): string {
  return status.toLowerCase().replace("_", " ");
}

/** One verification of a patch. Check output is untrusted text, rendered as text only. */
export function ChecksView({ run }: { run: TestRunSummary }) {
  const outputs = run.results.filter((r) => r.output.trim() !== "");
  return (
    <div className="grid grid-cols-1 gap-3">
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        <span>Patch v{run.patchVersion ?? "?"}</span>
        <Tag color={STATUS_COLOR[run.status]} className="me-0">
          {label(run.status)}
        </Tag>
        <span>{run.runnerImage}</span>
        {run.completedAt && <span>{new Date(run.completedAt).toLocaleTimeString()}</span>}
      </p>
      {run.error && <Alert type="error" showIcon title={run.error} />}
      {run.results.length === 0 ? (
        <p className="m-0 text-sm text-muted">{run.status === "RUNNING" ? "Running…" : "No checks ran."}</p>
      ) : (
        <DataTable
          size="small"
          columns={[
            { title: "Check", key: "check" },
            { title: "Command", key: "command" },
            { title: "Result", key: "result" },
            { title: "Time", key: "time", align: "right" },
          ]}
          rows={run.results.map((r) => ({
            key: r.profileId,
            cells: {
              check: (
                <span className="inline-flex items-center gap-2">
                  {r.profileId} <Tag className="me-0">{r.kind}</Tag>
                </span>
              ),
              command: <code>{r.command}</code>,
              result: (
                <Tag color={STATUS_COLOR[r.status]} className="me-0">
                  {label(r.status)}
                  {r.exitCode !== null && r.status !== "PASSED" && ` (exit ${r.exitCode})`}
                </Tag>
              ),
              time: `${(r.durationMs / 1000).toFixed(1)}s`,
            },
          }))}
        />
      )}
      {outputs.length > 0 && (
        <Collapse
          size="small"
          defaultActiveKey={outputs.filter((r) => r.status !== "PASSED").map((r) => r.profileId)}
          items={outputs.map((r) => ({
            key: r.profileId,
            forceRender: true,
            label: (
              <span className="text-sm">
                Output of <code>{r.profileId}</code>
                {r.outputTruncated && <Tag className="ms-2">truncated</Tag>}
              </span>
            ),
            children: <pre className="m-0 max-h-96 overflow-auto font-mono text-xs whitespace-pre">{r.output}</pre>,
          }))}
        />
      )}
    </div>
  );
}
