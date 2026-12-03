"use client";

import type { CheckKind, RepositoryChecks, RepositoryChecksResponse } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Button from "antd/es/button";
import Checkbox from "antd/es/checkbox";
import Input from "antd/es/input";
import InputNumber from "antd/es/input-number";
import Select from "antd/es/select";
import { useState } from "react";

interface Row {
  id: string;
  kind: CheckKind;
  command: string;
  timeoutMinutes: number;
}

interface FormState {
  install: { enabled: boolean; command: string; timeoutMinutes: number };
  checks: Row[];
}

const toCommand = (p: { executable: string; args: string[] }) => [p.executable, ...p.args].join(" ");
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));

function toForm(config: RepositoryChecks | null): FormState {
  return {
    install: config?.install
      ? { enabled: true, command: toCommand(config.install), timeoutMinutes: minutes(config.install.timeoutMs) }
      : { enabled: false, command: "", timeoutMinutes: 10 },
    checks: (config?.checks ?? []).map((c) => ({ id: c.id, kind: c.kind, command: toCommand(c), timeoutMinutes: minutes(c.timeoutMs) })),
  };
}

/** Commands are split on whitespace and never passed to a shell, so quoting is not supported. */
function split(command: string): { executable: string; args: string[] } {
  const [executable = "", ...args] = command.trim().split(/\s+/);
  return { executable, args };
}

function toConfig(form: FormState): RepositoryChecks {
  return {
    install: form.install.enabled ? { id: "install", ...split(form.install.command), timeoutMs: form.install.timeoutMinutes * 60_000 } : null,
    checks: form.checks.map((c) => ({ id: c.id.trim(), kind: c.kind, ...split(c.command), timeoutMs: c.timeoutMinutes * 60_000 })),
  };
}

/** `kinds` comes from the server page, so this client bundle does not load @codepilot/contracts at runtime. */
export function ChecksForm({
  repositoryId,
  configured,
  suggested,
  canEdit,
  kinds,
}: {
  repositoryId: string;
  configured: RepositoryChecks | null;
  suggested: RepositoryChecks | null;
  canEdit: boolean;
  kinds: readonly CheckKind[];
}) {
  const [form, setForm] = useState<FormState>(toForm(configured));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const updateRow = (i: number, patch: Partial<Row>) => setForm((f) => ({ ...f, checks: f.checks.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));

  async function save() {
    setPending(true);
    setMessage(null);
    const res = await fetch(`/api/repositories/${repositoryId}/checks`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(toConfig(form)),
    });
    if (res.ok) {
      setForm(toForm(((await res.json()) as RepositoryChecksResponse).configured));
      setMessage({ ok: true, text: "Saved. New verifications use these checks." });
    } else {
      const body = (await res.json().catch(() => null)) as { message?: string | string[] } | null;
      const detail = Array.isArray(body?.message) ? body.message.join("; ") : body?.message;
      setMessage({ ok: false, text: res.status === 403 ? "Needs maintain access" : (detail ?? "Save failed") });
    }
    setPending(false);
  }

  const disabled = !canEdit || pending;

  return (
    <div className="grid grid-cols-1 gap-4">
      {suggested && canEdit && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button onClick={() => setForm(toForm(suggested))} disabled={disabled}>
            Use detected checks
          </Button>
          <span className="text-muted">From the package.json scripts of the latest analyzed commit. Review them before saving.</span>
        </div>
      )}

      <h3 className="m-0 text-sm font-semibold">Install</h3>
      <Checkbox
        checked={form.install.enabled}
        disabled={disabled}
        onChange={(e) => setForm((f) => ({ ...f, install: { ...f.install, enabled: e.target.checked } }))}
      >
        Install dependencies first (npm, pnpm, or yarn with --ignore-scripts)
      </Checkbox>
      {form.install.enabled && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-60 flex-1"
            value={form.install.command}
            disabled={disabled}
            aria-label="Install command"
            placeholder="pnpm install --frozen-lockfile --ignore-scripts"
            onChange={(e) => setForm((f) => ({ ...f, install: { ...f.install, command: e.target.value } }))}
          />
          <InputNumber
            min={1}
            max={15}
            value={form.install.timeoutMinutes}
            disabled={disabled}
            aria-label="Install timeout in minutes"
            suffix="min"
            onChange={(v) => setForm((f) => ({ ...f, install: { ...f.install, timeoutMinutes: Number(v ?? 1) } }))}
          />
        </div>
      )}

      <h3 className="m-0 text-sm font-semibold">Checks, in order</h3>
      {form.checks.length === 0 && <p className="m-0 text-sm text-muted">No checks yet.</p>}
      {form.checks.map((row, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <Input className="w-32" value={row.id} disabled={disabled} aria-label="Check id" placeholder="test" onChange={(e) => updateRow(i, { id: e.target.value })} />
          <Select
            className="w-32"
            value={row.kind}
            disabled={disabled}
            aria-label="Check kind"
            options={kinds.map((k) => ({ value: k, label: k }))}
            onChange={(kind: CheckKind) => updateRow(i, { kind })}
          />
          <Input
            className="min-w-48 flex-1"
            value={row.command}
            disabled={disabled}
            aria-label="Command"
            placeholder="pnpm run test"
            onChange={(e) => updateRow(i, { command: e.target.value })}
          />
          <InputNumber
            min={1}
            max={15}
            value={row.timeoutMinutes}
            disabled={disabled}
            aria-label="Timeout in minutes"
            suffix="min"
            onChange={(v) => updateRow(i, { timeoutMinutes: Number(v ?? 1) })}
          />
          {canEdit && (
            <Button disabled={disabled} onClick={() => setForm((f) => ({ ...f, checks: f.checks.filter((_, j) => j !== i) }))}>
              Remove
            </Button>
          )}
        </div>
      ))}

      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={disabled || form.checks.length >= 10}
            onClick={() => setForm((f) => ({ ...f, checks: [...f.checks, { id: "", kind: "test", command: "", timeoutMinutes: 10 }] }))}
          >
            Add check
          </Button>
          <Button type="primary" loading={pending} disabled={disabled || form.checks.length === 0} onClick={save}>
            {pending ? "Saving…" : "Save checks"}
          </Button>
        </div>
      )}
      {message && <Alert type={message.ok ? "success" : "error"} showIcon title={message.text} />}
    </div>
  );
}
