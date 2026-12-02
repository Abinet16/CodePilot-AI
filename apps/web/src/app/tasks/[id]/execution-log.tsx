import type { TaskDetail } from "@codepilot/contracts";
import Tag from "antd/es/tag";
import { DataTable } from "@/components/data-table";
import { formatDuration, formatTokens, humanize } from "@/lib/format";
import { describeEvent } from "@/lib/progress";

const TONE_CLASS = { ok: "text-ok", bad: "text-bad", neutral: "" } as const;

/** Everything that happened to the task, oldest first. Payloads are untrusted and rendered as text. */
export function ExecutionLog({ events }: { events: TaskDetail["events"] }) {
  return (
    <ol className="m-0 list-none p-0 text-sm">
      {events.map((event) => {
        const { title, detail, tone } = describeEvent(event);
        return (
          <li key={event.id} className="grid grid-cols-[76px_1fr] gap-3 border-b border-line py-1.5 last:border-b-0">
            <time className="text-muted tabular-nums" dateTime={event.createdAt} title={new Date(event.createdAt).toLocaleString()}>
              {new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
            </time>
            <span className="min-w-0">
              <span className={TONE_CLASS[tone]}>{title}</span>
              {detail && <span className="block text-muted [overflow-wrap:anywhere]">{detail}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Each model call: stage, model, outcome, tokens, and why it failed. */
export function ModelCalls({ runs }: { runs: TaskDetail["runs"] }) {
  return (
    <DataTable
      size="small"
      columns={[
        { title: "#", key: "attempt" },
        { title: "Stage", key: "stage" },
        { title: "Model", key: "model" },
        { title: "Result", key: "result" },
        { title: "Time", key: "time", align: "right" },
        { title: "Tokens in / out", key: "tokens", align: "right" },
      ]}
      rows={runs.map((r) => ({
        key: r.attemptNumber,
        cells: {
          attempt: r.attemptNumber,
          stage: humanize(r.stage),
          model: r.model,
          result: (
            <>
              <Tag color={r.status === "FAILED" ? "error" : r.status === "SUCCEEDED" ? "success" : "default"} className="me-0">
                {r.status.toLowerCase()}
              </Tag>
              {r.error && <div className="max-w-md text-muted whitespace-normal">{r.error}</div>}
            </>
          ),
          time: r.completedAt ? formatDuration(new Date(r.completedAt).getTime() - new Date(r.startedAt).getTime()) : "running",
          tokens: `${formatTokens(r.inputTokens)} / ${formatTokens(r.outputTokens)}`,
        },
      }))}
    />
  );
}
