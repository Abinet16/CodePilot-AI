import Link from "next/link";
import type { ReactNode } from "react";

/** Page title with an optional back link, actions on the right, and a description underneath. */
export function PageHeader({ title, back, extra, children }: { title: ReactNode; back?: { href: string; label: string }; extra?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6">
      {back && (
        <p className="mb-2 text-sm">
          <Link href={back.href}>← {back.label}</Link>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="m-0 text-2xl font-semibold break-words">{title}</h1>
        {extra && <div className="flex flex-wrap items-center gap-2">{extra}</div>}
      </div>
      {children && <div className="mt-1 text-muted">{children}</div>}
    </header>
  );
}
