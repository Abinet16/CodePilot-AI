import type { PatchSummary } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Descriptions from "antd/es/descriptions";
import Tag from "antd/es/tag";

const STATUS_LABELS: Record<PatchSummary["status"], string> = {
  PROPOSED: "awaiting checks",
  VERIFIED: "checks passed",
  REJECTED: "rejected",
  SUPERSEDED: "superseded",
  SUBMITTED: "submitted",
};

/** What one patch attempt changed. The commit exists only in the worker's workspace until a PR is opened. */
export function PatchView({ patch }: { patch: PatchSummary }) {
  return (
    <div className="grid grid-cols-1 gap-3">
      <p className="m-0 text-sm text-muted">
        Version {patch.version} · implements plan v{patch.planVersion} · {STATUS_LABELS[patch.status]} · {patch.model}
      </p>
      <p className="m-0 font-semibold">{patch.commitMessage}</p>
      <p className="m-0 whitespace-pre-wrap">{patch.summary}</p>
      <Descriptions
        column={1}
        size="small"
        items={[
          { key: "branch", label: "Branch", children: <code>{patch.branchName}</code> },
          {
            key: "commit",
            label: "Commit",
            children: (
              <span>
                <code>{patch.commitSha.slice(0, 12)}</code> on <code>{patch.baseSha.slice(0, 12)}</code>
              </span>
            ),
          },
          {
            key: "changes",
            label: "Changes",
            children: (
              <span>
                {patch.files.length} files · <span className="text-ok">+{patch.additions}</span> <span className="text-bad">−{patch.deletions}</span>
              </span>
            ),
          },
        ]}
      />
      <ul className="m-0 grid list-none gap-1 p-0 text-sm">
        {patch.files.map((f) => (
          <li key={f.path}>
            <Tag className="me-2">{f.change}</Tag>
            <code className="break-all">{f.path}</code>{" "}
            <span className="text-muted">
              +{f.additions} −{f.deletions}
            </span>
          </li>
        ))}
      </ul>
      {patch.unchangedPlanFiles.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={
            <span>
              Planned but left unchanged:{" "}
              {patch.unchangedPlanFiles.map((p, i) => (
                <span key={p}>
                  {i > 0 && ", "}
                  <code>{p}</code>
                </span>
              ))}
            </span>
          }
        />
      )}
    </div>
  );
}
