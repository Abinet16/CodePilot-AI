import type { PlanSummary } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Tag from "antd/es/tag";

const STATUS: Record<PlanSummary["status"], { label: string; color?: string }> = {
  PROPOSED: { label: "awaiting review", color: "processing" },
  APPROVED: { label: "approved", color: "success" },
  CHANGES_REQUESTED: { label: "changes requested", color: "warning" },
};

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3 className="mt-4 mb-1.5 text-sm font-semibold">{title}</h3>
      <ul className="m-0 list-disc ps-5 text-sm">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </>
  );
}

/** One plan version. Model output is rendered as text only, never as HTML. */
export function PlanView({ summary }: { summary: PlanSummary }) {
  const plan = summary.plan;
  const status = STATUS[summary.status];
  return (
    <div>
      <p className="mt-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        <span>Version {summary.version}</span>
        <Tag color={status.color} className="me-0">
          {status.label}
        </Tag>
        <span>{summary.model}</span>
        {summary.reviewedBy && <span>reviewed by {summary.reviewedBy}</span>}
      </p>
      {!plan ? (
        <Alert type="error" showIcon title="This plan no longer passes validation and is not shown." />
      ) : (
        <>
          <p className="whitespace-pre-wrap">{plan.summary}</p>
          <h3 className="mt-4 mb-1.5 text-sm font-semibold">Files</h3>
          <ul className="m-0 grid list-none gap-1 p-0 text-sm">
            {plan.affectedFiles.map((f) => (
              <li key={f.path}>
                <Tag className="me-2">{f.change}</Tag>
                <code className="break-all">{f.path}</code>
                <span className="text-muted"> — {f.reason}</span>
              </li>
            ))}
          </ul>
          <h3 className="mt-4 mb-1.5 text-sm font-semibold">Steps</h3>
          <ol className="m-0 list-decimal ps-5 text-sm">
            {plan.implementationSteps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <List title="Verification" items={plan.testPlan} />
          <List title="Assumptions" items={plan.assumptions} />
          <List title="Risks" items={plan.risks} />
        </>
      )}
      {summary.feedback && (
        <Alert
          className="mt-4"
          type="info"
          title="Reviewer feedback"
          description={<span className="whitespace-pre-wrap">{summary.feedback}</span>}
        />
      )}
    </div>
  );
}
