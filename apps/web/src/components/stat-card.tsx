import Card from "antd/es/card";
import Statistic from "antd/es/statistic";
import Link from "next/link";
import type { ReactNode } from "react";

/** A headline number. With `href` the whole card is one link, named by its label and value. */
export function StatCard({ value, label, href }: { value: number | string; label: string; href?: string }) {
  const card = (
    <Card size="small" hoverable={!!href} className="h-full">
      <Statistic title={label} value={value} />
    </Card>
  );
  return href ? (
    <Link href={href} className="block h-full no-underline">
      {card}
    </Link>
  ) : (
    card
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="mt-6 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">{children}</div>;
}
