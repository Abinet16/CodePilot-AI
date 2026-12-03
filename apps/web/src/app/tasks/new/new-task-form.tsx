"use client";

import type { IssueSummary, TaskDetail } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Button from "antd/es/button";
import Card from "antd/es/card";
import Form from "antd/es/form";
import Input from "antd/es/input";
import Select from "antd/es/select";
import { useRouter } from "next/navigation";
import { useState } from "react";

interface Props {
  repositories: Array<{ id: string; fullName: string }>;
  selectedId: string;
  issues: IssueSummary[];
}

export function NewTaskForm({ repositories, selectedId, issues }: Props) {
  const router = useRouter();
  const [issueId, setIssueId] = useState("");
  const [description, setDescription] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setPending(true);
    setError(null);
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repositoryId: selectedId,
        ...(issueId ? { issueId } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
      }),
    });
    if (res.ok) {
      router.push(`/tasks/${((await res.json()) as TaskDetail).id}`);
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { message?: string; issues?: Array<{ message: string }> };
    setError(body.issues?.[0]?.message ?? body.message ?? "Could not create the task");
    setPending(false);
  }

  return (
    <Card>
      <Form layout="vertical" onFinish={submit} requiredMark={false}>
        <Form.Item label="Repository" htmlFor="task-repository">
          <Select
            id="task-repository"
            value={selectedId}
            options={repositories.map((r) => ({ value: r.id, label: r.fullName }))}
            onChange={(id: string) => router.push(`/tasks/new?repositoryId=${id}`)}
          />
        </Form.Item>

        <Form.Item label="Issue" htmlFor="task-issue" extra="Optional">
          <Select
            id="task-issue"
            value={issueId}
            showSearch={{ optionFilterProp: "label" }}
            options={[{ value: "", label: "No issue: describe the task below" }, ...issues.map((i) => ({ value: i.id, label: `#${i.number} ${i.title}` }))]}
            onChange={(id: string) => setIssueId(id)}
          />
        </Form.Item>

        <Form.Item label="Description" htmlFor="task-description" extra={issueId ? "Optional with an issue" : "At least 10 characters"}>
          <Input.TextArea
            id="task-description"
            rows={6}
            maxLength={10_000}
            value={description}
            placeholder="What should change? Mention files or functions if you know them, e.g. `paginate` in src/pagination.ts"
            onChange={(e) => setDescription(e.target.value)}
          />
        </Form.Item>

        {error && <Alert className="mb-4" type="error" showIcon title={error} />}
        <Button type="primary" htmlType="submit" loading={pending} disabled={!issueId && description.trim().length < 10}>
          {pending ? "Starting…" : "Start task"}
        </Button>
      </Form>
    </Card>
  );
}
