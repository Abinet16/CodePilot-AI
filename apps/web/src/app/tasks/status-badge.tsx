import type { TaskStatus } from "@codepilot/contracts";
import { isTerminal } from "@codepilot/contracts";
import Tag from "antd/es/tag";

export function StatusBadge({ status }: { status: TaskStatus }) {
  const color = status === "FAILED" ? "error" : status === "PR_OPENED" ? "success" : isTerminal(status) ? "default" : "processing";
  return (
    <Tag color={color} className="me-0">
      {status.toLowerCase().replace(/_/g, " ")}
    </Tag>
  );
}
