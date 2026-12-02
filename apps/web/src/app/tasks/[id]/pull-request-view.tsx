import type { PullRequestSummary } from "@codepilot/contracts";
import Descriptions from "antd/es/descriptions";
import Tag from "antd/es/tag";

const STATUS: Record<PullRequestSummary["status"], { label: string; color: string }> = {
  DRAFT: { label: "draft", color: "default" },
  OPEN: { label: "open", color: "success" },
  MERGED: { label: "merged", color: "success" },
  CLOSED: { label: "closed", color: "error" },
};

export function PullRequestView({ pr }: { pr: PullRequestSummary }) {
  const status = STATUS[pr.status];
  return (
    <div className="grid grid-cols-1 gap-3">
      <p className="m-0 flex flex-wrap items-center gap-2">
        <a href={pr.url} target="_blank" rel="noreferrer">
          Pull request #{pr.number}
        </a>
        <Tag color={status.color} className="me-0">
          {status.label}
        </Tag>
      </p>
      <Descriptions
        column={1}
        size="small"
        items={[
          {
            key: "branch",
            label: "Branch",
            children: (
              <span>
                <code>{pr.branchName}</code> → <code>{pr.baseBranch}</code>
              </span>
            ),
          },
          {
            key: "head",
            label: "Head",
            children: (
              <span>
                <code>{pr.headSha.slice(0, 12)}</code>
                {pr.patchVersion !== null && <span className="text-muted"> (patch v{pr.patchVersion})</span>}
              </span>
            ),
          },
          ...(pr.mergedAt ? [{ key: "merged", label: "Merged", children: new Date(pr.mergedAt).toLocaleString() }] : []),
          ...(!pr.mergedAt && pr.closedAt ? [{ key: "closed", label: "Closed", children: new Date(pr.closedAt).toLocaleString() }] : []),
          { key: "synced", label: "Synced", children: pr.lastSyncedAt ? new Date(pr.lastSyncedAt).toLocaleString() : "not yet" },
        ]}
      />
    </div>
  );
}
