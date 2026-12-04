import type { RepositoryPage, TaskPage, TaskStatusGroup } from "@codepilot/contracts";
import { TASK_STATUS_GROUP_NAMES } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/button-link";
import { PageHeader } from "@/components/page-header";
import { RouteTabs } from "@/components/route-tabs";
import { apiGet } from "@/lib/api";
import { RepositoryFilter } from "./repository-filter";
import { TaskTable } from "./task-table";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Tasks" };

const GROUP_LABELS: Record<TaskStatusGroup, string> = {
  review: "Needs review",
  active: "In progress",
  done: "PR opened",
  failed: "Failed",
  cancelled: "Cancelled",
};

type Search = { group?: string; repositoryId?: string; cursor?: string };

function href(params: Search): string {
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""));
  const text = query.toString();
  return text ? `/tasks?${text}` : "/tasks";
}

export default async function TasksPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const group = TASK_STATUS_GROUP_NAMES.includes(search.group as TaskStatusGroup) ? (search.group as TaskStatusGroup) : undefined;
  const repositoryId = search.repositoryId && /^[0-9a-f-]{36}$/.test(search.repositoryId) ? search.repositoryId : undefined;
  const cursor = search.cursor && /^[A-Za-z0-9_-]{1,512}$/.test(search.cursor) ? search.cursor : undefined;

  const query = new URLSearchParams({ limit: "25" });
  if (group) query.set("group", group);
  if (repositoryId) query.set("repositoryId", repositoryId);
  if (cursor) query.set("cursor", cursor);

  const [tasks, repos] = await Promise.all([apiGet<TaskPage>(`/tasks?${query}`), apiGet<RepositoryPage>("/repositories?limit=100")]);
  if (!tasks.ok && tasks.status === 401) redirect("/api/auth/github/login?returnTo=/tasks");

  const tabs = [
    { key: "all", label: "All", href: href({ repositoryId }) },
    ...TASK_STATUS_GROUP_NAMES.map((g) => ({ key: g, label: GROUP_LABELS[g], href: href({ group: g, repositoryId }) })),
  ];

  return (
    <>
      <PageHeader
        title="Tasks"
        extra={
          <ButtonLink type="primary" href="/tasks/new">
            New task
          </ButtonLink>
        }
      >
        Tasks on repositories you can access, newest first.
      </PageHeader>

      {repos.ok && repos.data.items.length > 1 && (
        <RepositoryFilter options={repos.data.items.map((r) => ({ value: r.id, label: r.fullName }))} value={repositoryId ?? ""} group={group} />
      )}

      <RouteTabs id="task-status" label="Filter by status" tabs={tabs} activeKey={group ?? "all"}>
        {!tasks.ok ? (
          <Alert type="error" showIcon title="Could not load tasks." />
        ) : (
          <>
            <TaskTable
              tasks={tasks.data.items}
              empty={group || repositoryId ? "No tasks match this filter." : "No tasks yet. Enable a repository, then start a task from an issue or a description."}
            />
            <div className="mt-4 flex justify-between">
              {cursor ? <ButtonLink href={href({ group, repositoryId })}>← Newest</ButtonLink> : <span />}
              {tasks.data.nextCursor && <ButtonLink href={href({ group, repositoryId, cursor: tasks.data.nextCursor })}>Older tasks →</ButtonLink>}
            </div>
          </>
        )}
      </RouteTabs>
    </>
  );
}
