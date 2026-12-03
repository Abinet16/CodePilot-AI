"use client";

import Alert from "antd/es/alert";
import Button from "antd/es/button";
import Input from "antd/es/input";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

const ERRORS: Record<number, string> = {
  400: "Feedback must be at least 10 characters",
  403: "Needs write access",
  409: "The plan changed; reload to see the latest version",
  503: "The task queue is unavailable; try again",
};

/** Approve the plan awaiting review, or send it back with feedback. Both name the version shown. */
export function PlanReview({ taskId, version, canRevise }: { taskId: string; version: number; canRevise: boolean }) {
  const router = useRouter();
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState<"approve" | "revise" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(action: "approve" | "revise") {
    setPending(action);
    setError(null);
    const path = action === "approve" ? "approve" : "request-changes";
    const body = action === "approve" ? { version } : { version, feedback };
    const res = await fetch(`/api/tasks/${taskId}/plan/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      setFeedback("");
      router.refresh();
    } else {
      setError(ERRORS[res.status] ?? "Request failed");
    }
    setPending(null);
  }

  return (
    <div className="mt-4 grid grid-cols-1 gap-4 border-t border-line pt-4">
      <div>
        <Button type="primary" onClick={() => submit("approve")} loading={pending === "approve"} disabled={pending !== null}>
          {pending === "approve" ? "Approving…" : `Approve plan v${version}`}
        </Button>
      </div>
      {error && <Alert type="error" showIcon title={error} />}
      {canRevise ? (
        <form
          className="grid grid-cols-1 gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void submit("revise");
          }}
        >
          <label htmlFor="plan-feedback" className="text-sm">
            Or request changes
          </label>
          <Input.TextArea
            id="plan-feedback"
            rows={3}
            maxLength={4000}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="What should the next version do differently?"
          />
          <div>
            <Button htmlType="submit" loading={pending === "revise"} disabled={pending !== null || feedback.trim().length < 10}>
              {pending === "revise" ? "Sending…" : "Request changes"}
            </Button>
          </div>
        </form>
      ) : (
        <p className="m-0 text-sm text-muted">This is the last revision allowed. Approve it, or cancel the task.</p>
      )}
    </div>
  );
}
