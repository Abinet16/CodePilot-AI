"use client";

import Select from "antd/es/select";
import { useRouter } from "next/navigation";

/** Narrows the task list to one repository; the choice lives in the URL, next to the status filter. */
export function RepositoryFilter({ options, value, group }: { options: Array<{ value: string; label: string }>; value: string; group?: string }) {
  const router = useRouter();
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor="repository-filter">Repository</label>
      <Select
        id="repository-filter"
        className="min-w-56"
        value={value}
        options={[{ value: "", label: "All repositories" }, ...options]}
        onChange={(repositoryId: string) => {
          const query = new URLSearchParams();
          if (group) query.set("group", group);
          if (repositoryId) query.set("repositoryId", repositoryId);
          const text = query.toString();
          router.push(text ? `/tasks?${text}` : "/tasks");
        }}
      />
    </div>
  );
}
