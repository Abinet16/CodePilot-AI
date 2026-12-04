import type { RepositoryPage } from "@codepilot/contracts";
import { MIN_PERMISSION_TO_ENABLE, hasPermission } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Tag from "antd/es/tag";
import Link from "next/link";
import { redirect } from "next/navigation";
import { DataTable } from "@/components/data-table";
import { ButtonLink } from "@/components/button-link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { apiGet } from "@/lib/api";
import { RepositoryToggle } from "./repository-toggle";

export const dynamic = "force-dynamic";

export default async function RepositoriesPage() {
  const repos = await apiGet<RepositoryPage>("/repositories?limit=100");
  if (!repos.ok && repos.status === 401) redirect("/api/auth/github/login?returnTo=/repositories");

  return (
    <>
      <PageHeader
        title="Repositories"
        extra={
          <ButtonLink type="primary" href="/api/github/install" external>
            Add repositories on GitHub
          </ButtonLink>
        }
      >
        You see the repositories GitHub says you can access. The agent only works on repositories that someone with write access has enabled.
      </PageHeader>

      {!repos.ok ? (
        <Alert type="error" showIcon title="Could not load repositories." />
      ) : repos.data.items.length === 0 ? (
        <EmptyState description="No repositories yet. Install the GitHub App on at least one repository to get started." />
      ) : (
        <DataTable
          columns={[
            { title: "Repository", key: "repository" },
            { title: "Your access", key: "access" },
            { title: "Agent", key: "agent" },
          ]}
          rows={repos.data.items.map((repo) => {
            const canChange = hasPermission(repo.permission, MIN_PERMISSION_TO_ENABLE) && repo.installationStatus === "ACTIVE";
            return {
              key: repo.id,
              cells: {
                repository: (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <Link href={`/repositories/${repo.id}`}>{repo.fullName}</Link>
                    {repo.isPrivate && <Tag className="me-0">private</Tag>}
                    {repo.installationStatus !== "ACTIVE" && (
                      <Tag color="error" className="me-0">
                        {repo.installationStatus.toLowerCase()}
                      </Tag>
                    )}
                  </span>
                ),
                access: repo.permission.toLowerCase(),
                agent: (
                  <span className="inline-flex flex-wrap items-center gap-3">
                    <RepositoryToggle repository={repo} canChange={canChange} reason={`Requires ${MIN_PERMISSION_TO_ENABLE.toLowerCase()} access and an active installation`} />
                    {repo.enabled && canChange && (
                      <Link className="text-sm" href={`/tasks/new?repositoryId=${repo.id}`}>
                        New task
                      </Link>
                    )}
                    {repo.enabled && (
                      <Link className="text-sm" href={`/repositories/${repo.id}/checks`}>
                        Checks
                      </Link>
                    )}
                  </span>
                ),
              },
            };
          })}
        />
      )}
    </>
  );
}
