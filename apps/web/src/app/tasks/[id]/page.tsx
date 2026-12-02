import type { PatchDetail, TaskDetail } from "@codepilot/contracts";
import { MAX_PLAN_VERSIONS, isTerminal } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Collapse from "antd/es/collapse";
import Descriptions from "antd/es/descriptions";
import Tag from "antd/es/tag";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { RouteTabs } from "@/components/route-tabs";
import { Section } from "@/components/section";
import { apiGet } from "@/lib/api";
import { formatDuration, formatTokens, formatUsd, relativeTime, shortSha } from "@/lib/format";
import { StatusBadge } from "../status-badge";
import { AutoRefresh } from "./auto-refresh";
import { CancelButton } from "./cancel-button";
import { ChecksView } from "./checks-view";
import { DiffView } from "./diff-view";
import { ExecutionLog, ModelCalls } from "./execution-log";
import { OpenPullRequestButton } from "./open-pr-button";
import { PatchView } from "./patch-view";
import { PlanReview } from "./plan-review";
import { PlanView } from "./plan-view";
import { ProgressStepper } from "./progress-stepper";
import { PullRequestView } from "./pull-request-view";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Task" };

const REASON_LABELS: Record<string, string> = {
  path_mentioned: "path mentioned",
  symbol_match: "symbol",
  text_match: "text match",
  instructions: "repo instructions",
};

export default async function TaskPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ patch?: string }> }) {
  const [{ id }, { patch: requestedPatch }] = await Promise.all([params, searchParams]);
  const result = await apiGet<TaskDetail>(`/tasks/${encodeURIComponent(id)}`);
  if (!result.ok && result.status === 401) redirect(`/api/auth/github/login?returnTo=/tasks/${encodeURIComponent(id)}`);
  if (!result.ok && (result.status === 404 || result.status === 400)) notFound();
  if (!result.ok) return <Alert type="error" showIcon title="Could not load the task." />;

  const task = result.data;
  const analysis = task.analysis;
  const active = !isTerminal(task.status) && task.status !== "AWAITING_PLAN_APPROVAL" && task.status !== "READY_FOR_REVIEW";
  const currentPlan = task.plans.at(-1);
  const earlierPlans = task.plans.slice(0, -1).reverse();
  const awaitingReview = task.status === "AWAITING_PLAN_APPROVAL" && currentPlan?.status === "PROPOSED";

  const latestPatch = task.patches.at(-1);
  const shownPatch = task.patches.find((p) => String(p.version) === requestedPatch) ?? latestPatch;
  const patchDetail = shownPatch ? await apiGet<PatchDetail>(`/tasks/${encodeURIComponent(id)}/patches/${shownPatch.version}`) : null;
  const [latestRun, ...earlierRuns] = [...task.checks].reverse();
  const elapsed = (task.completedAt ? new Date(task.completedAt).getTime() : Date.now()) - new Date(task.createdAt).getTime();

  return (
    <>
      {active && <AutoRefresh />}
      <PageHeader title={task.title || "Untitled task"} back={{ href: "/tasks", label: "Tasks" }} extra={!isTerminal(task.status) && <CancelButton taskId={task.id} />}>
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link href={`/repositories/${task.repositoryId}`}>{task.repositoryFullName}</Link>
          <StatusBadge status={task.status} />
          <span>
            started {relativeTime(task.createdAt)} · {formatDuration(elapsed)}
            {task.completedAt ? " in total" : " so far"}
          </span>
        </span>
      </PageHeader>
      <ProgressStepper task={task} />
      {task.failureReason && <Alert className="mt-4" type="error" showIcon title={task.failureReason} />}

      <Section title="Overview">
        <Descriptions
          column={1}
          size="small"
          items={[
            ...(task.issue
              ? [
                  {
                    key: "issue",
                    label: "Issue",
                    children: (
                      <span>
                        <a href={`https://github.com/${task.repositoryFullName}/issues/${task.issue.number}`} target="_blank" rel="noreferrer">
                          #{task.issue.number}
                        </a>{" "}
                        {task.issue.title} <span className="text-muted">({task.issue.state.toLowerCase()})</span>
                      </span>
                    ),
                  },
                ]
              : []),
            ...(task.description ? [{ key: "request", label: "Request", children: <span className="whitespace-pre-wrap">{task.description}</span> }] : []),
            {
              key: "commit",
              label: "Pinned commit",
              children: task.baseSha ? (
                <span>
                  <a href={`https://github.com/${task.repositoryFullName}/tree/${task.baseSha}`} target="_blank" rel="noreferrer">
                    <code>{shortSha(task.baseSha)}</code>
                  </a>
                  {analysis && <span className="text-muted"> on {analysis.branch}</span>}
                </span>
              ) : (
                <span className="text-muted">not pinned yet</span>
              ),
            },
            ...(task.branchName ? [{ key: "branch", label: "Branch", children: <code>{task.branchName}</code> }] : []),
            ...(task.pullRequest
              ? [
                  {
                    key: "pr",
                    label: "Pull request",
                    children: (
                      <span>
                        <a href={task.pullRequest.url} target="_blank" rel="noreferrer">
                          #{task.pullRequest.number}
                        </a>{" "}
                        <span className="text-muted">{task.pullRequest.status.toLowerCase()}</span>
                      </span>
                    ),
                  },
                ]
              : []),
            {
              key: "usage",
              label: "Model usage",
              children: `${formatTokens(task.usage.inputTokens)} in · ${formatTokens(task.usage.outputTokens)} out · about ${formatUsd(task.usage.estimatedCostUsd)}`,
            },
            { key: "approval", label: "Plan approval", children: task.requirePlanApproval ? "required" : "automatic" },
          ]}
        />
      </Section>

      {(currentPlan || task.status === "PLANNING") && (
        <Section title="Implementation plan" id="plan">
          {currentPlan ? (
            <>
              <PlanView summary={currentPlan} />
              {awaitingReview && <PlanReview taskId={task.id} version={currentPlan.version} canRevise={currentPlan.version < MAX_PLAN_VERSIONS} />}
              {earlierPlans.length > 0 && (
                <Collapse
                  className="mt-4"
                  size="small"
                  items={earlierPlans.map((p) => ({ key: String(p.version), forceRender: true, label: `Version ${p.version}`, children: <PlanView summary={p} /> }))}
                />
              )}
            </>
          ) : (
            <p className="m-0 text-muted">The agent is writing a plan…</p>
          )}
        </Section>
      )}

      {(task.pullRequest || task.status === "OPENING_PR") && (
        <Section title="Pull request" id="pull-request">
          {task.pullRequest ? <PullRequestView pr={task.pullRequest} /> : <p className="m-0 text-muted">Pushing the branch and opening the draft pull request…</p>}
        </Section>
      )}

      {(shownPatch || task.status === "GENERATING_PATCH") && (
        <Section title="Patch" id="patch">
          {!shownPatch ? (
            <p className="m-0 text-muted">The agent is writing the patch…</p>
          ) : (
            <PatchVersions task={task} shown={shownPatch.version}>
              <PatchView patch={shownPatch} />
              {patchDetail?.ok ? <DiffView diff={patchDetail.data.diff} /> : <Alert className="mt-3" type="error" showIcon title="Could not load the diff." />}
            </PatchVersions>
          )}
        </Section>
      )}

      {(task.checks.length > 0 || task.status === "RUNNING_CHECKS") && (
        <Section title="Checks" id="checks">
          <div className="grid grid-cols-1 gap-3">
            {task.status === "RUNNING_CHECKS" && task.checks.at(-1)?.status !== "RUNNING" && <p className="m-0 text-muted">Starting the sandbox…</p>}
            {task.status === "REPAIRING" && <p className="m-0 text-muted">Checks failed; the agent is repairing the patch…</p>}
            {task.status === "READY_FOR_REVIEW" && (
              <Alert type="success" showIcon title={`Checks passed on patch v${latestPatch?.version}. Passing checks are evidence, not proof: review the diff.`} />
            )}
          </div>
          {task.status === "READY_FOR_REVIEW" && latestPatch?.status === "VERIFIED" && (
            <OpenPullRequestButton taskId={task.id} patchVersion={latestPatch.version} />
          )}
          {latestRun && (
            <div className="mt-3">
              <ChecksView run={latestRun} />
            </div>
          )}
          {earlierRuns.length > 0 && (
            <Collapse
              className="mt-4"
              size="small"
              items={earlierRuns.map((run) => ({
                key: run.id,
                forceRender: true,
                label: `Patch v${run.patchVersion ?? "?"} · ${run.status.toLowerCase().replace("_", " ")}`,
                children: <ChecksView run={run} />,
              }))}
            />
          )}
        </Section>
      )}

      <Section title="Execution log" id="log">
        <ExecutionLog events={task.events} />
      </Section>

      {task.runs.length > 0 && (
        <Section title="Model calls" id="model-calls">
          <p className="mt-0 text-sm text-muted">
            {task.runs.length} calls · {formatTokens(task.usage.inputTokens)} input and {formatTokens(task.usage.outputTokens)} output tokens · about{" "}
            {formatUsd(task.usage.estimatedCostUsd)}
          </p>
          <ModelCalls runs={task.runs} />
        </Section>
      )}

      {analysis && (
        <Section title="Repository analysis" id="analysis">
          <Descriptions
            column={1}
            size="small"
            items={[
              {
                key: "language",
                label: "Language",
                children: (
                  <span>
                    {analysis.profile.primaryLanguage ?? "unknown"}
                    {!analysis.profile.supported && (
                      <Tag color="error" className="ms-2">
                        unsupported
                      </Tag>
                    )}
                  </span>
                ),
              },
              { key: "package-manager", label: "Package manager", children: analysis.profile.packageManager ?? "none" },
              { key: "frameworks", label: "Frameworks", children: analysis.profile.frameworks.join(", ") || "none detected" },
              {
                key: "tests",
                label: "Tests",
                children: `${analysis.profile.testFrameworks.join(", ") || "none detected"} · ${analysis.profile.testFileCount} test files`,
              },
              {
                key: "indexed",
                label: "Indexed",
                children: (
                  <span>
                    {analysis.stats.indexedFiles} files ({Math.round(analysis.stats.indexedBytes / 1024)} KB)
                    {analysis.stats.truncated && (
                      <Tag color="error" className="ms-2">
                        truncated
                      </Tag>
                    )}
                  </span>
                ),
              },
            ]}
          />
          <h3 className="mt-4 mb-1 text-sm font-semibold">Relevant code</h3>
          <p className="mt-0 text-sm text-muted">
            {analysis.snippets.length} snippets · {analysis.budget.usedChars.toLocaleString()} of {analysis.budget.maxChars.toLocaleString()} characters
            {analysis.budget.droppedSnippets > 0 && ` · ${analysis.budget.droppedSnippets} lower-ranked chunks left out`}
          </p>
          {analysis.snippets.length > 0 && (
            <Collapse
              size="small"
              items={analysis.snippets.map((s) => ({
                key: `${s.path}:${s.startLine}`,
                forceRender: true,
                label: (
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    <code className="break-all">
                      {s.path}:{s.startLine}–{s.endLine}
                    </code>
                    {s.reasons.map((r) => (
                      <Tag key={r} className="me-0">
                        {REASON_LABELS[r] ?? r}
                      </Tag>
                    ))}
                  </span>
                ),
                // Repository content is rendered as text only, never as HTML.
                children: <pre className="m-0 overflow-x-auto font-mono text-xs">{s.content}</pre>,
              }))}
            />
          )}
        </Section>
      )}
    </>
  );
}

/** Patch versions as tabs (`?patch=n`), so every attempt's diff stays reviewable; a single version needs no tabs. */
function PatchVersions({ task, shown, children }: { task: TaskDetail; shown: number; children: ReactNode }) {
  if (task.patches.length <= 1) return <>{children}</>;
  return (
    <RouteTabs
      id="patch-versions"
      label="Patch versions"
      scroll={false}
      activeKey={String(shown)}
      tabs={task.patches.map((p) => ({ key: String(p.version), label: `v${p.version}`, note: p.status.toLowerCase(), href: `/tasks/${task.id}?patch=${p.version}` }))}
    >
      {children}
    </RouteTabs>
  );
}
