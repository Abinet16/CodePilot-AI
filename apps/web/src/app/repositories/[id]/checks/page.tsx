import type { RepositoryChecksResponse, RepositoryPage } from "@codepilot/contracts";
import { CHECK_KINDS, MIN_PERMISSION_TO_CONFIGURE_CHECKS } from "@codepilot/contracts";
import Alert from "antd/es/alert";
import Card from "antd/es/card";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { apiGet } from "@/lib/api";
import { ChecksForm } from "./checks-form";

export const dynamic = "force-dynamic";

export default async function RepositoryChecksPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [checks, repos] = await Promise.all([
    apiGet<RepositoryChecksResponse>(`/repositories/${encodeURIComponent(id)}/checks`),
    apiGet<RepositoryPage>("/repositories?limit=100"),
  ]);
  if (!checks.ok && checks.status === 401) redirect(`/api/auth/github/login?returnTo=/repositories/${encodeURIComponent(id)}/checks`);
  if (!checks.ok && (checks.status === 404 || checks.status === 400)) notFound();
  if (!checks.ok) return <Alert type="error" showIcon title="Could not load the checks." />;

  const repository = repos.ok ? repos.data.items.find((r) => r.id === id) : undefined;
  const { configured, suggested, canEdit, updatedBy, updatedAt } = checks.data;

  return (
    <>
      <PageHeader title={`Checks${repository ? ` · ${repository.fullName}` : ""}`} back={{ href: `/repositories/${id}`, label: repository?.fullName ?? "Repository" }}>
        <p className="m-0">
          After the agent writes a patch, these commands run in a disposable container: the install step with network access and lifecycle scripts
          disabled, then each check with no network, as a non-root user, under CPU, memory, and time limits. The agent never chooses a command; it only
          reads the results.
        </p>
        {updatedBy && updatedAt && (
          <p className="mb-0 text-sm">
            Last changed by {updatedBy} on {new Date(updatedAt).toLocaleString()}.
          </p>
        )}
      </PageHeader>
      <div className="grid grid-cols-1 gap-3">
        {!configured && <Alert type="warning" showIcon title="No checks are configured yet, so tasks on this repository stop at RUNNING_CHECKS." />}
        {!canEdit && <Alert type="info" showIcon title={`Only people with ${MIN_PERMISSION_TO_CONFIGURE_CHECKS.toLowerCase()} access on GitHub can change checks.`} />}
      </div>
      <Card className="mt-6">
        <ChecksForm repositoryId={id} configured={configured} suggested={suggested} canEdit={canEdit} kinds={CHECK_KINDS} />
      </Card>
    </>
  );
}
