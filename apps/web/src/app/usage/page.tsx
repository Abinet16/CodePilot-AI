import type { UsageReport, UsageTotalsByKey } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DataTable } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RouteTabs } from "@/components/route-tabs";
import { Section } from "@/components/section";
import { StatCard, StatGrid } from "@/components/stat-card";
import { apiGet } from "@/lib/api";
import { formatTokens, formatUsd } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Usage" };

const WINDOWS = [7, 30, 90] as const;

export default async function UsagePage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { days: requested } = await searchParams;
  const days = WINDOWS.find((d) => String(d) === requested) ?? 30;
  const result = await apiGet<UsageReport>(`/usage?days=${days}`);
  if (!result.ok && result.status === 401) redirect("/api/auth/github/login?returnTo=/usage");
  if (!result.ok) return <Alert type="error" showIcon title="Could not load usage." />;

  const report = result.data;
  const { totals } = report;
  // Cost when there is any, so the chart shows spend; tokens for free providers such as Ollama.
  const byCost = totals.estimatedCostUsd > 0;
  const value = (d: UsageTotalsByKey) => (byCost ? d.estimatedCostUsd : d.inputTokens + d.outputTokens);
  const peak = Math.max(...report.daily.map(value), 0);

  return (
    <>
      <PageHeader title="Usage">
        Model calls made for tasks you started. Costs are estimates at list price; free tiers and local models are not billed.
      </PageHeader>

      <RouteTabs id="usage-window" label="Time window" tabs={WINDOWS.map((d) => ({ key: String(d), label: `Last ${d} days`, href: `/usage?days=${d}` }))} activeKey={String(days)}>
        <StatGrid>
          <StatCard value={formatUsd(totals.estimatedCostUsd)} label="estimated cost" />
          <StatCard value={formatTokens(totals.inputTokens)} label="input tokens" />
          <StatCard value={formatTokens(totals.outputTokens)} label="output tokens" />
          <StatCard value={totals.calls.toLocaleString()} label="model calls" />
        </StatGrid>

        <Section title={byCost ? "Cost per day" : "Tokens per day"}>
          {totals.calls === 0 ? (
            <EmptyState description="No model calls in this window." />
          ) : (
            <>
              <div
                className="flex h-32 items-end gap-0.5 border-b border-line pb-1"
                role="img"
                aria-label={`${byCost ? "Cost" : "Tokens"} per day over the last ${days} days`}
              >
                {report.daily.map((d) => {
                  const v = value(d);
                  const label = `${d.key}: ${byCost ? formatUsd(d.estimatedCostUsd) : `${formatTokens(v)} tokens`}, ${d.calls} calls`;
                  return (
                    <div
                      key={d.key}
                      title={label}
                      className={`min-w-0.5 flex-1 rounded-t-sm ${v === 0 ? "bg-line" : "bg-accent"}`}
                      style={{ height: `${peak > 0 ? Math.max(2, (v / peak) * 100) : 2}%` }}
                    />
                  );
                })}
              </div>
              <div className="flex justify-between text-xs text-muted">
                <span>{report.daily[0]?.key}</span>
                <span>{report.daily.at(-1)?.key}</span>
              </div>
            </>
          )}
        </Section>

        <div className="grid grid-cols-1 gap-x-6 md:grid-cols-2">
          <Breakdown title="By model" rows={report.byModel} />
          <Breakdown title="By provider" rows={report.byProvider} />
        </div>
        <Breakdown title="By repository" rows={report.byRepository} />
      </RouteTabs>
    </>
  );
}

function Breakdown({ title, rows }: { title: string; rows: UsageTotalsByKey[] }) {
  return (
    <Section title={title}>
      {rows.length === 0 ? (
        <EmptyState description="Nothing yet." />
      ) : (
        <DataTable
          size="small"
          columns={[
            { title: title.replace("By ", ""), key: "key" },
            { title: "Calls", key: "calls", align: "right" },
            { title: "Tokens", key: "tokens", align: "right" },
            { title: "Cost", key: "cost", align: "right" },
          ]}
          rows={rows.map((r) => ({
            key: r.key,
            cells: { key: r.key, calls: r.calls.toLocaleString(), tokens: formatTokens(r.inputTokens + r.outputTokens), cost: formatUsd(r.estimatedCostUsd) },
          }))}
        />
      )}
    </Section>
  );
}
