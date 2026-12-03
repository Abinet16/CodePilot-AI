import type { RepositoryDetail } from "@codepilot/contracts";
import { MIN_PERMISSION_TO_ENABLE, hasPermission } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Descriptions from "antd/es/descriptions";
import Tag from "antd/es/tag";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ButtonLink } from "@/components/button-link";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { StatCard, StatGrid } from "@/components/stat-card";
import { apiGet } from "@/lib/api";
import { relativeTime, shortSha } from "@/lib/format";
import { TaskTable } from "../../tasks/task-table";
import { RepositoryToggle } from "../repository-toggle";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Repository" };

export default async function RepositoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await apiGet<RepositoryDetail>(`/repositories/${encodeURIComponent(id)}`);
  if (!result.ok && result.status === 401) redirect(`/api/auth/github/login?returnTo=/repositories/${encodeURIComponent(id)}`);
  if (!result.ok && (result.status === 404 || result.status === 400)) notFound();
  if (!result.ok) return <Alert type="error" showIcon title="Could not load the repository." />;

  const repo = result.data;
  const canChange = hasPermission(repo.permission, MIN_PERMISSION_TO_ENABLE) && repo.installationStatus === "ACTIVE";
  const canStart = repo.enabled && canChange;
  const snapshot = repo.latestSnapshot;

  return (
    <>
      <PageHeader
        title={repo.fullName}
        back={{ href: "/repositories", label: "Repositories" }}
        extra={
          <>
            <RepositoryToggle repository={repo} canChange={canChange} reason={`Requires ${MIN_PERMISSION_TO_ENABLE.toLowerCase()} access and an active installation`} />
            {canStart && (
              <ButtonLink type="primary" href={`/tasks/new?repositoryId=${repo.id}`}>
                New task
              </ButtonLink>
            )}
          </>
        }
      >
        <a href={`https://github.com/${repo.fullName}`} target="_blank" rel="noreferrer">
          View on GitHub
        </a>{" "}
        · default branch <code>{repo.defaultBranch}</code> · your access: {repo.permission.toLowerCase()}
        {repo.isPrivate && " · private"}
      </PageHeader>
      {repo.installationStatus !== "ACTIVE" && <Alert type="error" showIcon title={`The GitHub App installation is ${repo.installationStatus.toLowerCase()}.`} />}

      <StatGrid>
        <StatCard href={`/tasks?repositoryId=${repo.id}&group=review`} value={repo.taskCounts.review} label="waiting for review" />
        <StatCard href={`/tasks?repositoryId=${repo.id}&group=active`} value={repo.taskCounts.active} label="in progress" />
        <StatCard href={`/tasks?repositoryId=${repo.id}&group=done`} value={repo.taskCounts.done} label="PRs opened" />
        <StatCard href={`/tasks?repositoryId=${repo.id}&group=failed`} value={repo.taskCounts.failed} label="failed" />
        <StatCard href={`/tasks/new?repositoryId=${repo.id}`} value={repo.openIssues} label="open issues" />
      </StatGrid>

      <div className="grid grid-cols-1 gap-x-6 md:grid-cols-2">
        <Section title="Index">
          {snapshot ? (
            <Descriptions
              column={1}
              size="small"
              items={[
                {
                  key: "commit",
                  label: "Commit",
                  children: (
                    <span>
                      <code>{shortSha(snapshot.commitSha)}</code> <span className="text-muted">indexed {relativeTime(snapshot.indexedAt)}</span>
                    </span>
                  ),
                },
                { key: "language", label: "Language", children: snapshot.primaryLanguage ?? "unknown" },
                { key: "package-manager", label: "Package manager", children: snapshot.packageManager ?? "none detected" },
                { key: "tests", label: "Tests", children: snapshot.testFrameworks.join(", ") || "none detected" },
                { key: "files", label: "Files", children: `${snapshot.indexedFiles.toLocaleString()} indexed` },
              ]}
            />
          ) : (
            <p className="m-0 text-sm text-muted">Not indexed yet. The first task analyzes the head of the default branch.</p>
          )}
        </Section>
        <Section title="Checks">
          <p className="mt-0 text-sm">
            {repo.checksConfigured ? (
              <>
                <Tag color="success">Configured</Tag> Patches are verified in the sandbox before review.
              </>
            ) : (
              <>
                <Tag color="error">Not configured</Tag> Tasks stop at checks until a maintainer sets them up.
              </>
            )}
          </p>
          <p className="mb-0 text-sm">
            <Link href={`/repositories/${repo.id}/checks`}>{repo.checksConfigured ? "View checks →" : "Set up checks →"}</Link>
          </p>
        </Section>
      </div>

      <Section
        title="Recent tasks"
        extra={
          <Link className="text-sm" href={`/tasks?repositoryId=${repo.id}`}>
            All tasks for this repository →
          </Link>
        }
      >
        <TaskTable tasks={repo.recentTasks} showRepository={false} empty="No tasks on this repository yet." />
      </Section>
    </>
  );
}
