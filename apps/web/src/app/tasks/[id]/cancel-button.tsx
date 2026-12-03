"use client";

import Button from "antd/es/button";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function CancelButton({ taskId }: { taskId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    if (!window.confirm("Cancel this task?")) return;
    setPending(true);
    setError(null);
    const res = await fetch(`/api/tasks/${taskId}/cancel`, { method: "POST" });
    if (res.ok) router.refresh();
    else setError(res.status === 403 ? "Needs write access" : res.status === 409 ? "Task already finished" : "Cancel failed");
    setPending(false);
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Button danger onClick={cancel} loading={pending}>
        {pending ? "Cancelling…" : "Cancel task"}
      </Button>
      {error && (
        <span className="text-sm text-bad" role="status">
          {error}
        </span>
      )}
    </span>
  );
}
