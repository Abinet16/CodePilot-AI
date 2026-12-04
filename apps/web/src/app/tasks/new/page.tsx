import type { IssuePage, RepositoryPage } from "@codepilot/contracts";
import { MIN_PERMISSION_TO_ENABLE, hasPermission } from "@codepilot/contracts";
import Card from "antd/es/card";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { apiGet } from "@/lib/api";
import { NewTaskForm } from "./new-task-form";

export const dynamic = "force-dynamic";

export default async function NewTaskPage({ searchParams }: { searchParams: Promise<{ repositoryId?: string }> }) {
  const { repositoryId } = await searchParams;
  const repos = await apiGet<RepositoryPage>("/repositories?limit=100");
  if (!repos.ok && repos.status === 401) redirect("/api/auth/github/login?returnTo=/tasks/new");

  const eligible = repos.ok
    ? repos.data.items.filter((r) => r.enabled && r.installationStatus === "ACTIVE" && hasPermission(r.permission, MIN_PERMISSION_TO_ENABLE))
    : [];
  const selected = eligible.find((r) => r.id === repositoryId) ?? eligible[0];
  const issues = selected ? await apiGet<IssuePage>(`/repositories/${selected.id}/issues?limit=100`) : null;

  return (
    <>
      <PageHeader title="New task">
        The agent analyzes the repository at the current head of its default branch, then proposes a plan for you to approve.
      </PageHeader>
      {eligible.length === 0 ? (
        <Card>
          <p className="m-0">
            No repositories are ready. <Link href="/repositories">Enable a repository</Link> you have write access to first.
          </p>
        </Card>
      ) : (
        <NewTaskForm repositories={eligible.map((r) => ({ id: r.id, fullName: r.fullName }))} selectedId={selected!.id} issues={issues?.ok ? issues.data.items : []} />
      )}
    </>
  );
}
