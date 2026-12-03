import type { DashboardResponse, HealthResponse } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Badge from "antd/es/badge";
import Link from "next/link";
import { ButtonLink } from "@/components/button-link";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { StatCard, StatGrid } from "@/components/stat-card";
import { apiGet } from "@/lib/api";
import { formatTokens, formatUsd } from "@/lib/format";
import { TaskTable } from "./tasks/task-table";

export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ login?: string }> }) {
  const [{ login }, dashboard] = await Promise.all([searchParams, apiGet<DashboardResponse>("/dashboard")]);
  if (dashboard.ok) return <Dashboard data={dashboard.data} />;
  return <Landing loginDenied={login === "denied"} />;
}

function Dashboard({ data }: { data: DashboardResponse }) {
  const { counts, pullRequests, repositories, usage } = data;
  const openPrs = pullRequests.DRAFT + pullRequests.OPEN;
  return (
    <>
      <PageHeader
        title="Dashboard"
        extra={
          <ButtonLink type="primary" href="/tasks/new">
            New task
          </ButtonLink>
        }
      >
        Everything the agent is doing on repositories you can access, and what is waiting on you.
      </PageHeader>

      <StatGrid>
        <StatCard href="/tasks?group=review" value={counts.review} label="waiting for review" />
        <StatCard href="/tasks?group=active" value={counts.active} label="in progress" />
        <StatCard href="/tasks?group=done" value={counts.done} label={`PRs opened · ${openPrs} open, ${pullRequests.MERGED} merged`} />
        <StatCard href="/tasks?group=failed" value={counts.failed} label="failed" />
        <StatCard
          href="/usage"
          value={formatUsd(usage.estimatedCostUsd)}
          label={`${formatTokens(usage.inputTokens + usage.outputTokens)} tokens in ${usage.days} days`}
        />
      </StatGrid>

      <Section title="Waiting for you">
        <p className="mt-0 mb-3 text-sm text-muted">Plans to approve and verified patches to review, oldest first.</p>
        <TaskTable tasks={data.needsReview} empty="Nothing is waiting for review." />
      </Section>

      <Section
        title="Recent tasks"
        extra={
          <Link className="text-sm" href="/tasks">
            All tasks →
          </Link>
        }
      >
        <TaskTable
          tasks={data.recent}
          empty={repositories.enabled === 0 ? "No tasks yet. Enable a repository to start one." : "No tasks yet. Start one from an issue or a description."}
        />
      </Section>

      <p className="mt-6 text-sm text-muted">
        {repositories.enabled} of {repositories.visible} repositories enabled · <Link href="/repositories">Manage repositories</Link>
      </p>
    </>
  );
}

async function Landing({ loginDenied }: { loginDenied: boolean }) {
  const health = await apiGet<HealthResponse>("/health");
  return (
    <>
      <PageHeader title="CodePilot AI">
        Issue → plan → patch → verified checks → draft pull request, with a human approving every step that matters.
      </PageHeader>
      {loginDenied && <Alert className="mb-4" type="warning" showIcon title="GitHub sign-in was cancelled." />}
      <ButtonLink type="primary" size="large" href="/api/auth/github/login" external>
        Sign in with GitHub
      </ButtonLink>
      <Section title="System status">
        {health.ok ? (
          <ul className="m-0 grid list-none gap-1 p-0">
            {Object.entries(health.data.checks).map(([name, state]) => (
              <li key={name}>
                <Badge status={state === "ok" ? "success" : "error"} text={`${name}: ${state}`} />
              </li>
            ))}
          </ul>
        ) : (
          <Alert type="error" showIcon title="API unreachable" />
        )}
      </Section>
    </>
  );
}
